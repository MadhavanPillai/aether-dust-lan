import {
  CALIBRATION_STEPS,
  CALIBRATION_STEP_MAP,
  createBackCamTiltPreset,
  createBottomCenterTvPreset,
} from './screen-calibration.js';

const PINCH_CAPTURE_COOLDOWN_MS = 550;

/**
 * Coordinates interactive 4-corner + center TV calibration and the quick
 * Bottom-Center TV preset between the Phone/Laptop camera and the TV Display.
 */
export class CalibrationWizard {
  constructor({
    filter,
    getTracker = () => null,
    sendCalibrationState = () => {},
    storageKeyPrefix = 'aetherdust_tv_cal',
    onStateChange = () => {},
    onMessage = () => {},
    onCapture = () => {},
  }) {
    this.filter = filter;
    this.getTracker = getTracker;
    this.sendCalibrationState = sendCalibrationState;
    this.storageKeyPrefix = storageKeyPrefix;
    this.onStateChange = onStateChange;
    this.onMessage = onMessage;
    this.onCapture = onCapture;

    this.active = false;
    this.stepIndex = 0;
    this.singlePointMode = false;
    this.draftPoints = {};
    this.lastCaptureMs = -Infinity;
    this.facingMode = 'user';
  }

  getStorageKey(facingMode = this.facingMode) {
    return `${this.storageKeyPrefix}_${facingMode}`;
  }

  setFacingMode(facingMode) {
    this.facingMode = facingMode || 'user';
    if (this.active) {
      this.cancel();
    }
    const restored = this.restoreSaved();
    if (!restored) {
      this.applyBottomCenterPreset(false);
    }
  }

  restoreSaved() {
    try {
      const raw = window.localStorage?.getItem(this.getStorageKey());
      if (!raw) {
        this.emitState();
        return false;
      }
      const parsed = JSON.parse(raw);
      const res = this.filter.loadScreenCalibration(parsed);
      this.emitState();
      return res.ok;
    } catch {
      this.emitState();
      return false;
    }
  }

  persistCurrent() {
    try {
      const exported = this.filter.exportScreenCalibration();
      if (exported) {
        window.localStorage?.setItem(this.getStorageKey(), JSON.stringify(exported));
      } else {
        window.localStorage?.removeItem(this.getStorageKey());
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  applyBottomCenterPreset(announce = true) {
    const res = createBottomCenterTvPreset(this.facingMode);
    if (!res.ok) return res;
    this.filter.setCalibration(res.calibration);
    this.persistCurrent();
    this.active = false;
    this.emitState({ statusText: 'Bottom-Center TV Preset Active' });
    if (announce) {
      this.onMessage('Calibrated for Phone at Bottom-Center of TV');
    }
    return res;
  }

  applyBackCamTiltPreset(tiltDeg = 20, wideAngle = true, announce = true) {
    const res = createBackCamTiltPreset(tiltDeg, wideAngle);
    if (!res.ok) return res;
    this.filter.setCalibration(res.calibration);
    this.persistCurrent();
    this.active = false;
    this.emitState({ statusText: `Back Cam Tilt ${tiltDeg}°${wideAngle ? ' Wide' : ''}` });
    if (announce) {
      this.onMessage(`Back Cam calibrated (${tiltDeg}° tilt${wideAngle ? ', Wide-Angle' : ''})`);
    }
    return res;
  }

  getCurrentStep() {
    return CALIBRATION_STEPS[this.stepIndex] || CALIBRATION_STEPS[0];
  }

  getCapturedKeys() {
    return Object.keys(this.draftPoints).filter((k) => Boolean(this.draftPoints[k]));
  }

  getStateSnapshot() {
    const step = this.getCurrentStep();
    const cal = this.filter.calibration;
    return {
      active: this.active,
      stepIndex: this.stepIndex,
      totalSteps: CALIBRATION_STEPS.length,
      step,
      singlePointMode: this.singlePointMode,
      draftPoints: { ...this.draftPoints },
      capturedKeys: this.getCapturedKeys(),
      isCalibrated: Boolean(cal?.homography),
      preset: cal?.preset || 'none',
      hasCenter: Boolean(cal?.hasCenter),
      rmsError: cal?.rmsError ?? null,
    };
  }

  emitState(extraTvPayload = {}) {
    const snap = this.getStateSnapshot();
    const tracker = this.getTracker();
    if (tracker?.setCalibrationOverlay) {
      tracker.setCalibrationOverlay(
        this.active
          ? {
              active: true,
              activeKey: snap.step.key,
              captured: snap.draftPoints,
            }
          : null,
      );
    }

    this.onStateChange(snap);

    this.sendCalibrationState({
      type: 'calibration-state',
      active: this.active,
      stepKey: snap.step.key,
      stepLabel: snap.step.label,
      stepShort: snap.step.short,
      stepIndex: snap.stepIndex,
      totalSteps: snap.totalSteps,
      target: snap.step.target,
      prompt: snap.step.prompt,
      capturedKeys: snap.capturedKeys,
      singlePointMode: snap.singlePointMode,
      ...extraTvPayload,
    });
  }

  startFull() {
    this.active = true;
    this.singlePointMode = false;
    this.stepIndex = 0;
    this.draftPoints = {};
    this.lastCaptureMs = performance.now();
    this.emitState();
    this.onMessage(`${this.getCurrentStep().prompt} — pinch or tap Lock Point`);
  }

  startSingle(key) {
    const idx = CALIBRATION_STEPS.findIndex((s) => s.key === key);
    if (idx === -1) return;
    const existing = this.filter.calibration?.points;
    if (existing) {
      this.draftPoints = {
        tl: { ...existing.tl },
        tr: { ...existing.tr },
        br: { ...existing.br },
        bl: { ...existing.bl },
        ...(existing.center ? { center: { ...existing.center } } : {}),
      };
    } else {
      this.draftPoints = {};
    }
    this.active = true;
    this.singlePointMode = true;
    this.stepIndex = idx;
    this.lastCaptureMs = performance.now();
    this.emitState();
    this.onMessage(`Re-locking ${CALIBRATION_STEP_MAP[key].label} — pinch or tap Lock Point`);
  }

  cancel() {
    this.active = false;
    this.singlePointMode = false;
    this.draftPoints = {};
    this.emitState();
    this.onMessage('Calibration cancelled');
  }

  handlePinchEvent(now = performance.now()) {
    if (!this.active) return false;
    if (now - this.lastCaptureMs < PINCH_CAPTURE_COOLDOWN_MS) return true;
    this.captureCurrentPoint({ useStablePrePinch: true, now });
    return true;
  }

  captureCurrentPoint({ useStablePrePinch = false, now = performance.now() } = {}) {
    if (!this.active) return { ok: false, error: 'Calibration not active' };
    const pt = useStablePrePinch
      ? this.filter.getStableCalibrationPoint()
      : this.filter.getCurrentRawPoint();

    if (!pt) {
      this.onMessage('No hand detected — hold your hand clearly in camera view');
      return { ok: false, error: 'No hand detected' };
    }

    const step = this.getCurrentStep();
    this.draftPoints[step.key] = { x: pt.x, y: pt.y };
    this.lastCaptureMs = now;
    this.onCapture(step.key, pt);

    if (this.singlePointMode || this.stepIndex >= CALIBRATION_STEPS.length - 1) {
      const res = this.filter.setScreenCalibration(this.draftPoints, {
        preset: `custom-5pt:${this.facingMode}`,
      });
      if (!res.ok) {
        this.onMessage(res.error || 'Calibration failed — please retry');
        this.active = false;
        this.emitState();
        return res;
      }
      this.persistCurrent();
      this.active = false;
      this.singlePointMode = false;
      this.emitState({ completed: true });
      this.onMessage('5-Point TV Calibration locked & saved');
      return res;
    }

    this.stepIndex += 1;
    this.emitState();
    this.onMessage(`${this.getCurrentStep().prompt} — pinch or tap Lock Point`);
    return { ok: true };
  }
}
