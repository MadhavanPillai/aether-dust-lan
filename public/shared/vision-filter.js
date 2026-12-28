import {
  applyHomography,
  buildScreenCalibration,
  createBottomCenterTvPreset,
} from './screen-calibration.js';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function lowPassAlpha(cutoffHz, dt) {
  const tau = 1 / (2 * Math.PI * Math.max(0.01, cutoffHz));
  return 1 / (1 + tau / Math.max(1e-4, dt));
}

class OneEuroAxis {
  constructor(minCutoff = 1.25, beta = 0.028, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  filter(x, dt) {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    const dx = (x - this.xPrev) / Math.max(1e-4, dt);
    const aD = lowPassAlpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const aX = lowPassAlpha(cutoff, dt);
    const xHat = aX * x + (1 - aX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

// 11 key landmarks for compact UDP ghost-hand rendering
const GHOST_JOINT_INDICES = [0, 2, 4, 5, 8, 9, 12, 13, 16, 17, 20];

export function extractCompactHandJoints(landmarks, mirrorX = true) {
  if (!landmarks || landmarks.length < 21) return null;
  const palm = landmarks[9];
  const wrist = landmarks[0];
  const palmSpan = Math.max(0.04, Math.hypot(palm.x - wrist.x, palm.y - wrist.y));
  const out = [];

  for (let i = 0; i < GHOST_JOINT_INDICES.length; i++) {
    const lm = landmarks[GHOST_JOINT_INDICES[i]];
    const dx = (mirrorX ? -(lm.x - palm.x) : lm.x - palm.x) / palmSpan;
    const dy = (lm.y - palm.y) / palmSpan;
    out.push(Math.round(dx * 100) / 100, Math.round(dy * 100) / 100);
  }
  return out;
}

/**
 * VisionHandFilter:
 * - Applies Bottom-Center TV preset, Back-Cam Tilt preset, or 5-point homography.
 * - Normalizes hand-to-camera distance using smoothed apparent palm span so stepping closer
 *   or farther from the camera nullifies zoom effects (scale-invariant screen mapping).
 * - Uses One-Euro adaptive filtering + velocity smoothing for buttery-smooth UDP sync.
 * - Detects open hand (`open`) vs pinch/closed fist (`gather`) with hysteresis.
 */
export class VisionHandFilter {
  constructor(options = {}) {
    this.mirrorX = options.mirrorX ?? true;
    this.marginX = options.marginX ?? 0.08;
    this.marginY = options.marginY ?? 0.08;
    this.pinchCloseRatio = options.pinchCloseRatio ?? 0.42;
    this.pinchReleaseRatio = options.pinchReleaseRatio ?? 0.56;
    this.fistCloseRatio = options.fistCloseRatio ?? 1.05;
    this.fistReleaseRatio = options.fistReleaseRatio ?? 1.28;
    this.normalizeDistance = options.normalizeDistance ?? true;
    this.refPalmSpan = options.refPalmSpan ?? 0.14;
    this.filteredPalmSpan = null;

    this.filterX = new OneEuroAxis(options.minCutoff ?? 1.25, options.beta ?? 0.028);
    this.filterY = new OneEuroAxis(options.minCutoff ?? 1.25, options.beta ?? 0.028);

    this.calibration = null;
    this.offsetX = 0;
    this.offsetY = 0;

    this.lastTimeMs = null;
    this.lastX = null;
    this.lastY = null;
    this.vx = 0;
    this.vy = 0;
    this.isGathering = false;
    this.isPinched = false;

    this.rawHistory = [];
    this.currentRaw = null;

    if (options.useBottomCenterPreset !== false) {
      const preset = createBottomCenterTvPreset('user');
      if (preset.ok) this.calibration = preset.calibration;
    }
  }

  configure(opts = {}) {
    if (typeof opts.mirrorX === 'boolean') this.mirrorX = opts.mirrorX;
    if (typeof opts.marginX === 'number') this.marginX = opts.marginX;
    if (typeof opts.marginY === 'number') this.marginY = opts.marginY;
    if (typeof opts.normalizeDistance === 'boolean') {
      this.normalizeDistance = opts.normalizeDistance;
    }
    if (typeof opts.refPalmSpan === 'number' && opts.refPalmSpan > 0.03) {
      this.refPalmSpan = opts.refPalmSpan;
    }
  }

  /**
   * Locks the current apparent palm size as the 1.0x reference distance.
   */
  lockReferenceDistance() {
    if (this.filteredPalmSpan && this.filteredPalmSpan > 0.035) {
      this.refPalmSpan = this.filteredPalmSpan;
      return this.refPalmSpan;
    }
    return null;
  }

  resetTracking() {
    this.filterX.reset();
    this.filterY.reset();
    this.lastTimeMs = null;
    this.lastX = null;
    this.lastY = null;
    this.vx = 0;
    this.vy = 0;
    this.isGathering = false;
    this.isPinched = false;
    this.filteredPalmSpan = null;
  }

  setCalibration(cal) {
    this.calibration = cal || null;
  }

  clearCalibration() {
    this.calibration = null;
  }

  setScreenCalibration(points, options = {}) {
    const res = buildScreenCalibration(points, options);
    if (res.ok) {
      this.calibration = res.calibration;
    }
    return res;
  }

  loadScreenCalibration(saved) {
    if (!saved?.points) return { ok: false, error: 'Invalid calibration payload' };
    return this.setScreenCalibration(saved.points, {
      inset: saved.inset,
      preset: saved.preset || 'saved',
    });
  }

  exportScreenCalibration() {
    if (!this.calibration?.points) return null;
    return {
      version: 1,
      preset: this.calibration.preset,
      inset: this.calibration.inset,
      points: this.calibration.points,
    };
  }

  getCurrentRawPoint() {
    return this.currentRaw ? { ...this.currentRaw } : null;
  }

  getStableCalibrationPoint() {
    if (this.rawHistory.length === 0) return this.getCurrentRawPoint();
    const idx = Math.max(0, this.rawHistory.length - 4);
    return { ...this.rawHistory[idx] };
  }

  mapCameraToScreen(u, v, scaleComp = 1.0) {
    let sx;
    let sy;
    if (this.calibration?.homography) {
      const mapped = applyHomography(this.calibration.homography, u, v);
      if (mapped) {
        sx = mapped.x + this.offsetX;
        sy = mapped.y + this.offsetY;
      }
    }
    if (sx === undefined || sy === undefined) {
      sx = (u - this.marginX) / Math.max(0.1, 1 - 2 * this.marginX) + this.offsetX;
      sy = (v - this.marginY) / Math.max(0.1, 1 - 2 * this.marginY) + this.offsetY;
    }

    // Distance normalization around screen center (0.5, 0.5) nullifies camera zoom effects:
    // stepping closer (larger palm -> scaleComp < 1) prevents overshooting;
    // stepping farther (smaller palm -> scaleComp > 1) keeps full screen reach.
    const normX = 0.5 + (sx - 0.5) * scaleComp;
    const normY = 0.5 + (sy - 0.5) * scaleComp;

    return {
      x: clamp(normX, -0.05, 1.05),
      y: clamp(normY, -0.05, 1.05),
    };
  }

  /**
   * Processes 21 MediaPipe hand landmarks and returns a compact, distance-normalized,
   * smoothed hand state with velocity for dead-reckoning interpolation on TV.
   */
  update(landmarks, nowMs = performance.now()) {
    if (!landmarks || landmarks.length < 21) return null;

    const wrist = landmarks[0];
    const thumbTip = landmarks[4];
    const indexMcp = landmarks[5];
    const indexTip = landmarks[8];
    const middleMcp = landmarks[9];
    const middleTip = landmarks[12];
    const ringTip = landmarks[16];
    const pinkyTip = landmarks[20];

    // Anchor at palm center (wrist-to-middleMcp blend) so finger curling doesn't jerk position
    const rawU = this.mirrorX
      ? 1 - (middleMcp.x * 0.78 + wrist.x * 0.22)
      : middleMcp.x * 0.78 + wrist.x * 0.22;
    const rawV = middleMcp.y * 0.78 + wrist.y * 0.22;

    this.currentRaw = { x: rawU, y: rawV };
    this.rawHistory.push(this.currentRaw);
    if (this.rawHistory.length > 10) this.rawHistory.shift();

    const dt =
      this.lastTimeMs === null
        ? 1 / 30
        : clamp((nowMs - this.lastTimeMs) / 1000, 0.004, 0.14);
    this.lastTimeMs = nowMs;

    // Smooth apparent palm size to normalize distance from camera (nullifying zoom effects)
    const palmSpan = Math.max(0.03, Math.hypot(middleMcp.x - wrist.x, middleMcp.y - wrist.y));
    if (this.filteredPalmSpan === null) {
      this.filteredPalmSpan = palmSpan;
    } else {
      const spanAlpha = 1 - Math.exp(-3.2 * dt); // ~310ms time constant (steady against brief curls)
      this.filteredPalmSpan += (palmSpan - this.filteredPalmSpan) * spanAlpha;
    }

    const scaleComp = this.normalizeDistance
      ? clamp(this.refPalmSpan / Math.max(0.035, this.filteredPalmSpan), 0.45, 2.25)
      : 1.0;

    const mapped = this.mapCameraToScreen(rawU, rawV, scaleComp);
    const x = clamp(this.filterX.filter(mapped.x, dt), 0, 1);
    const y = clamp(this.filterY.filter(mapped.y, dt), 0, 1);

    // Lock Z to constant 0.5 so camera distance changes never cause zoom/depth jumps
    const z = 0.5;

    // Smooth screen-space velocity (normalized units / sec) for TV fluid interpolation
    if (this.lastX !== null && this.lastY !== null) {
      const instVx = clamp((x - this.lastX) / dt, -4.5, 4.5);
      const instVy = clamp((y - this.lastY) / dt, -4.5, 4.5);
      const velAlpha = 1 - Math.exp(-14 * dt);
      this.vx += (instVx - this.vx) * velAlpha;
      this.vy += (instVy - this.vy) * velAlpha;
    }
    this.lastX = x;
    this.lastY = y;

    // Palm-normalized pinch & fist detection with hysteresis
    const refSpan = Math.max(0.035, Math.hypot(indexMcp.x - wrist.x, indexMcp.y - wrist.y));
    const pinchDist = Math.hypot(thumbTip.x - indexTip.x, thumbTip.y - indexTip.y) / refSpan;
    const avgTipDist =
      (Math.hypot(indexTip.x - wrist.x, indexTip.y - wrist.y) +
        Math.hypot(middleTip.x - wrist.x, middleTip.y - wrist.y) +
        Math.hypot(ringTip.x - wrist.x, ringTip.y - wrist.y) +
        Math.hypot(pinkyTip.x - wrist.x, pinkyTip.y - wrist.y)) /
      (4 * refSpan);

    const prevPinched = this.isPinched;
    if (!this.isPinched && pinchDist < this.pinchCloseRatio) {
      this.isPinched = true;
    } else if (this.isPinched && pinchDist > this.pinchReleaseRatio) {
      this.isPinched = false;
    }
    const pinchEdge = !prevPinched && this.isPinched;

    const isFist = this.isGathering
      ? avgTipDist < this.fistReleaseRatio
      : avgTipDist < this.fistCloseRatio;
    this.isGathering = this.isPinched || isFist;

    const openFactor = clamp((avgTipDist - 0.85) / 1.05, 0, 1);

    return {
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
      z,
      vx: Math.round(this.vx * 1000) / 1000,
      vy: Math.round(this.vy * 1000) / 1000,
      scaleComp: Math.round(scaleComp * 100) / 100,
      state: this.isGathering ? 'gather' : 'open',
      openFactor: Math.round(openFactor * 100) / 100,
      pinchEdge,
      joints: extractCompactHandJoints(landmarks, this.mirrorX),
      raw: { x: rawU, y: rawV },
    };
  }
}
