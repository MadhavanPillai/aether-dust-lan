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
  constructor(minCutoff = 1.6, beta = 0.045, dCutoff = 1.0) {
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

// 11 key landmarks for compact UDP ghost-hand rendering:
// wrist (0), thumb tip (4), index mcp (5), index tip (8),
// middle mcp (9), middle tip (12), ring mcp (13), ring tip (16),
// pinky mcp (17), pinky tip (20), thumb mcp (2)
const GHOST_JOINT_INDICES = [0, 2, 4, 5, 8, 9, 12, 13, 16, 17, 20];

/**
 * Extracts compact normalized local hand joints relative to palm center (landmark 9)
 * so the TV can draw a crisp, tiny, semi-transparent 3D hand cursor from ~140 bytes per UDP packet.
 */
export function extractCompactHandJoints(landmarks, mirrorX = true) {
  if (!landmarks || landmarks.length < 21) return null;
  const palm = landmarks[9];
  const wrist = landmarks[0];
  const palmSpan = Math.max(0.04, Math.hypot(palm.x - wrist.x, palm.y - wrist.y));
  const out = [];

  for (let i = 0; i < GHOST_JOINT_INDICES.length; i++) {
    const lm = landmarks[GHOST_JOINT_INDICES[i]];
    const dx = ((mirrorX ? -(lm.x - palm.x) : lm.x - palm.x) / palmSpan);
    const dy = ((lm.y - palm.y) / palmSpan);
    out.push(Math.round(dx * 100) / 100, Math.round(dy * 100) / 100);
  }
  return out;
}

/**
 * VisionHandFilter:
 * - Applies Bottom-Center TV preset or 5-point homography to raw MediaPipe landmarks.
 * - Uses One-Euro adaptive filtering for buttery-smooth yet ultra-responsive 3D dragging.
 * - Detects:
 *   * `open`   : open palm / fingers for Dumbledore fluid ribbon dragging
 *   * `gather` : thumb+index pinch OR closed fist to gather stardust into a levitating orb
 *   * `flickUp`: rapid upward sweep while open (triggers Patronus cast if enabled)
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
    this.flickVelocityThreshold = options.flickVelocityThreshold ?? -1.65;
    this.flickCooldownMs = options.flickCooldownMs ?? 1200;

    this.filterX = new OneEuroAxis(options.minCutoff ?? 1.8, options.beta ?? 0.055);
    this.filterY = new OneEuroAxis(options.minCutoff ?? 1.8, options.beta ?? 0.055);
    this.filterZ = new OneEuroAxis(1.2, 0.02);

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
    this.lastFlickMs = -Infinity;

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
  }

  resetTracking() {
    this.filterX.reset();
    this.filterY.reset();
    this.filterZ.reset();
    this.lastTimeMs = null;
    this.lastX = null;
    this.lastY = null;
    this.vx = 0;
    this.vy = 0;
    this.isGathering = false;
    this.isPinched = false;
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
    // Use point ~120ms prior to pinch so pinch motion doesn't pull the calibration target
    const idx = Math.max(0, this.rawHistory.length - 4);
    return { ...this.rawHistory[idx] };
  }

  mapCameraToScreen(u, v) {
    if (this.calibration?.homography) {
      const mapped = applyHomography(this.calibration.homography, u, v);
      if (mapped) {
        return {
          x: clamp(mapped.x + this.offsetX, -0.05, 1.05),
          y: clamp(mapped.y + this.offsetY, -0.05, 1.05),
        };
      }
    }
    const sx = (u - this.marginX) / Math.max(0.1, 1 - 2 * this.marginX);
    const sy = (v - this.marginY) / Math.max(0.1, 1 - 2 * this.marginY);
    return {
      x: clamp(sx + this.offsetX, -0.05, 1.05),
      y: clamp(sy + this.offsetY, -0.05, 1.05),
    };
  }

  /**
   * Processes 21 MediaPipe hand landmarks and returns a compact, smoothed hand state.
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

    // Anchor at palm-index blend for rock-steady dragging + accurate pointing
    const rawU = this.mirrorX
      ? 1 - (middleMcp.x * 0.65 + indexTip.x * 0.35)
      : middleMcp.x * 0.65 + indexTip.x * 0.35;
    const rawV = middleMcp.y * 0.65 + indexTip.y * 0.35;

    this.currentRaw = { x: rawU, y: rawV };
    this.rawHistory.push(this.currentRaw);
    if (this.rawHistory.length > 10) this.rawHistory.shift();

    const mapped = this.mapCameraToScreen(rawU, rawV);
    const dt =
      this.lastTimeMs === null
        ? 1 / 60
        : clamp((nowMs - this.lastTimeMs) / 1000, 0.004, 0.12);
    this.lastTimeMs = nowMs;

    const x = clamp(this.filterX.filter(mapped.x, dt), 0, 1);
    const y = clamp(this.filterY.filter(mapped.y, dt), 0, 1);

    // Depth proxy from apparent palm size (larger palm = closer to camera/TV)
    const palmSize = Math.hypot(middleMcp.x - wrist.x, middleMcp.y - wrist.y);
    const normZ = clamp((palmSize - 0.08) / 0.24, 0, 1);
    const z = this.filterZ.filter(normZ, dt);

    // Smoothed screen velocity (normalized units / sec)
    if (this.lastX !== null && this.lastY !== null) {
      const instVx = (x - this.lastX) / dt;
      const instVy = (y - this.lastY) / dt;
      this.vx = this.vx * 0.45 + instVx * 0.55;
      this.vy = this.vy * 0.45 + instVy * 0.55;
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

    // Upward flick detection (only when hand is open & moving fast upward)
    let flickUp = false;
    if (
      !this.isGathering &&
      this.vy < this.flickVelocityThreshold &&
      Math.abs(this.vy) > Math.abs(this.vx) * 1.25 &&
      nowMs - this.lastFlickMs > this.flickCooldownMs
    ) {
      flickUp = true;
      this.lastFlickMs = nowMs;
    }

    return {
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
      z: Math.round(z * 1000) / 1000,
      vx: Math.round(this.vx * 1000) / 1000,
      vy: Math.round(this.vy * 1000) / 1000,
      state: this.isGathering ? 'gather' : 'open',
      openFactor: Math.round(openFactor * 100) / 100,
      pinchEdge,
      flickUp,
      joints: extractCompactHandJoints(landmarks, this.mirrorX),
      raw: { x: rawU, y: rawV },
    };
  }
}
