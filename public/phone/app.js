import { CalibrationWizard } from '../shared/calibration-wizard.js';
import { HandTracker } from '../shared/hand-tracker.js';
import { MobileLatencyProfiler } from '../shared/latency-profiler.js';
import {
  DENSITY_PRESETS,
  fetchServerInfo,
  getRoomFromUrl,
  setRoomInUrl,
} from '../shared/protocol.js';
import { RtcRoomClient } from '../shared/rtc.js';
import { VisionHandFilter } from '../shared/vision-filter.js';

const roomBadge = document.getElementById('roomBadge');
const tvDot = document.getElementById('tvDot');
const tvStatus = document.getElementById('tvStatus');
const telemetryPill = document.getElementById('telemetryPill');
const mobileLatencyOverlay = document.getElementById('mobileLatencyOverlay');
const togglePerfBtn = document.getElementById('togglePerfBtn');

const camVideo = document.getElementById('camVideo');
const previewCanvas = document.getElementById('previewCanvas');
const previewOverlayMsg = document.getElementById('previewOverlayMsg');
const gestureBadge = document.getElementById('gestureBadge');

const startCamBtn = document.getElementById('startCamBtn');
const flipCamBtn = document.getElementById('flipCamBtn');
const resToggleBtn = document.getElementById('resToggleBtn');
const handsToggleBtn = document.getElementById('handsToggleBtn');
const resetDustBtn = document.getElementById('resetDustBtn');

const densityLabel = document.getElementById('densityLabel');
const densityBtns = Array.from(document.querySelectorAll('.density-btn'));

const calStatusText = document.getElementById('calStatusText');
const bottomCenterBtn = document.getElementById('bottomCenterBtn');
const calibrate5ptBtn = document.getElementById('calibrate5ptBtn');
const backTiltSlider = document.getElementById('backTiltSlider');
const backTiltVal = document.getElementById('backTiltVal');
const wideAngleBtn = document.getElementById('wideAngleBtn');
const lockDistBtn = document.getElementById('lockDistBtn');
const calWizardPanel = document.getElementById('calWizardPanel');
const calPromptText = document.getElementById('calPromptText');
const lockPointBtn = document.getElementById('lockPointBtn');
const cancelCalBtn = document.getElementById('cancelCalBtn');

const touchpad = document.getElementById('touchpad');

let facingMode = 'user';
let ultraFastRes = false;
let maxHands = 1;
let wideAngle = true;
let backTiltDeg = 20;
let currentDensityId = 'medium';
let latestRttMs = null;
let rtc = null;
let perfOverlayVisible = true;

const mobileProfiler = new MobileLatencyProfiler(60);

function setPerfOverlayVisible(visible) {
  perfOverlayVisible = Boolean(visible);
  mobileLatencyOverlay?.classList.toggle('hidden', !perfOverlayVisible);
  togglePerfBtn?.classList.toggle('btn-active', perfOverlayVisible);
}

togglePerfBtn?.addEventListener('click', () => setPerfOverlayVisible(!perfOverlayVisible));
mobileLatencyOverlay?.addEventListener('click', () => setPerfOverlayVisible(false));

const filter = new VisionHandFilter({ mirrorX: true, useBottomCenterPreset: true });

let tracker = null;
const wizard = new CalibrationWizard({
  filter,
  getTracker: () => tracker,
  sendCalibrationState: (payload) => rtc?.sendEvent(payload, 'tv'),
  onStateChange: (snap) => {
    calWizardPanel.classList.toggle('hidden', !snap.active);
    if (snap.active) {
      calPromptText.textContent = `${snap.stepIndex + 1}/${snap.totalSteps}: ${snap.step.prompt}`;
    } else if (snap.preset.startsWith('back-tilt')) {
      calStatusText.textContent = `Back-Cam Tilt ${backTiltDeg}°${wideAngle ? ' (Wide)' : ''}`;
    } else if (snap.preset.startsWith('bottom-center-tv')) {
      calStatusText.textContent = `Bottom-Center TV Preset (${facingMode === 'user' ? 'Front' : 'Back'} Cam)`;
    } else if (snap.isCalibrated) {
      calStatusText.textContent = `Custom 5-Point Calibrated (${facingMode === 'user' ? 'Front' : 'Back'} Cam)`;
    } else {
      calStatusText.textContent = 'Default Camera Mapping';
    }
  },
  onMessage: (msg) => {
    calStatusText.textContent = msg;
  },
});

function updateDensityUi() {
  const preset = DENSITY_PRESETS[currentDensityId] || DENSITY_PRESETS.medium;
  densityLabel.textContent = preset.label;
  for (const btn of densityBtns) {
    btn.classList.toggle('btn-active', btn.dataset.density === currentDensityId);
  }
}

function updateCamButtons() {
  const camLabel = facingMode === 'user' ? 'Front' : 'Back';
  flipCamBtn.textContent = `Cam: ${camLabel}`;
  startCamBtn.textContent = tracker?.running ? 'Stop Camera' : `Start ${camLabel} Camera`;
}

tracker = new HandTracker({
  videoEl: camVideo,
  canvasEl: previewCanvas,
  filter,
  facingMode,
  maxHands,
  idealWidth: 320,
  idealHeight: 240,
  onStatus: (msg) => {
    previewOverlayMsg.innerHTML = msg;
  },
  onResult: ({ hands, fps, inferMs, tFrame, tInferDone, width, height, resolution }) => {
    const tSend = performance.now();
    const pktMeta = mobileProfiler.recordFrame({
      tFrame: tFrame ?? tSend,
      tInferDone: tInferDone ?? tSend,
      tSend,
      width,
      height,
    });
    const snap = mobileProfiler.getSnapshot();

    const rttLabel = latestRttMs != null ? `${latestRttMs}ms` : '--';
    telemetryPill.textContent = `UDP ${rttLabel} · ${fps} FPS · ${inferMs}ms (${resolution})`;
    if (perfOverlayVisible && mobileLatencyOverlay) {
      mobileLatencyOverlay.textContent = `${snap.fps.toFixed(1)} FPS | Infer ${snap.inferAvgMs.toFixed(1)}ms | P95 ${snap.inferP95Ms.toFixed(1)}ms | ${snap.resolution}`;
    }

    if (hands.length === 0) {
      gestureBadge.classList.add('hidden');
      return;
    }

    const primary = hands[0];
    gestureBadge.classList.remove('hidden');
    gestureBadge.textContent = primary.state === 'gather' ? 'HOLD PIECE' : 'FABRIC DRAG';
    gestureBadge.classList.toggle('gather', primary.state === 'gather');

    if (wizard.active) {
      if (primary.pinchEdge) {
        wizard.handlePinchEvent();
      }
      return;
    }

    // Stream each tracked hand + smoothed velocity + compact telemetry over unordered UDP DataChannel
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      rtc?.sendHand(
        {
          t: 'h',
          s: h.slot,
          x: h.x,
          y: h.y,
          vx: h.vx,
          vy: h.vy,
          st: h.state === 'gather' ? 'g' : 'o',
          j: h.joints,
          seq: pktMeta.seq,
          tSend: pktMeta.tSend,
          inferMs: pktMeta.inferMs,
          postMs: pktMeta.postMs,
          mFps: pktMeta.mFps,
          res: pktMeta.res,
        },
        'tv',
      );
    }
  },
});

startCamBtn.addEventListener('click', async () => {
  if (tracker.running) {
    tracker.stop();
    previewOverlayMsg.classList.remove('hidden');
    previewOverlayMsg.innerHTML = 'Camera paused.<br />Tap <strong>Start Camera</strong> to resume.';
    gestureBadge.classList.add('hidden');
    updateCamButtons();
    return;
  }

  try {
    previewOverlayMsg.classList.remove('hidden');
    await tracker.start(facingMode);
    previewOverlayMsg.classList.add('hidden');
    updateCamButtons();
  } catch (err) {
    previewOverlayMsg.classList.remove('hidden');
    previewOverlayMsg.textContent = err.message || 'Could not start camera';
  }
});

flipCamBtn.addEventListener('click', async () => {
  facingMode = facingMode === 'user' ? 'environment' : 'user';
  wizard.setFacingMode(facingMode);
  if (facingMode === 'environment') {
    wizard.applyBackCamTiltPreset(backTiltDeg, wideAngle, true);
  }
  updateCamButtons();
  if (tracker.running) {
    try {
      await tracker.start(facingMode);
    } catch (err) {
      previewOverlayMsg.classList.remove('hidden');
      previewOverlayMsg.textContent = err.message || 'Camera switch failed';
    }
  }
});

resToggleBtn.addEventListener('click', async () => {
  ultraFastRes = !ultraFastRes;
  const w = ultraFastRes ? 256 : 320;
  const h = ultraFastRes ? 192 : 240;
  resToggleBtn.textContent = ultraFastRes ? 'Res: 256×192 Fast' : 'Res: 320×240';
  await tracker.setResolution(w, h);
});

handsToggleBtn.addEventListener('click', () => {
  maxHands = maxHands === 1 ? 2 : 1;
  handsToggleBtn.textContent = `Hands: ${maxHands}`;
  tracker.setMaxHands(maxHands);
});

for (const btn of densityBtns) {
  btn.addEventListener('click', () => {
    const id = btn.dataset.density;
    if (!DENSITY_PRESETS[id]) return;
    currentDensityId = id;
    updateDensityUi();
    rtc?.sendEvent({ type: 'settings-sync', density: currentDensityId }, 'tv');
  });
}

resetDustBtn.addEventListener('click', () => {
  rtc?.sendEvent({ type: 'reset-dust' }, 'tv');
});

bottomCenterBtn.addEventListener('click', () => {
  wizard.applyBottomCenterPreset(true);
});

backTiltSlider.addEventListener('input', () => {
  backTiltDeg = Number(backTiltSlider.value) || 0;
  backTiltVal.textContent = `${backTiltDeg}°`;
  wizard.applyBackCamTiltPreset(backTiltDeg, wideAngle, true);
});

wideAngleBtn.addEventListener('click', async () => {
  wideAngle = !wideAngle;
  wideAngleBtn.textContent = wideAngle ? 'Wide: ON' : 'Wide: OFF';
  wideAngleBtn.classList.toggle('btn-active', wideAngle);
  await tracker.setWideAngle(wideAngle);
  if (facingMode === 'environment') {
    wizard.applyBackCamTiltPreset(backTiltDeg, wideAngle, true);
  }
});

lockDistBtn.addEventListener('click', () => {
  const locked = filter.lockReferenceDistance();
  calStatusText.textContent = locked
    ? `Distance normalized at current reach (${Math.round(locked * 100)}%)`
    : 'Hold your hand in view first to lock distance';
});

calibrate5ptBtn.addEventListener('click', () => {
  if (!tracker.running) {
    calStatusText.textContent = 'Start the camera first to run 5-point calibration.';
    return;
  }
  wizard.startFull();
});

lockPointBtn.addEventListener('click', () => {
  wizard.captureCurrentPoint({ useStablePrePinch: false });
});

cancelCalBtn.addEventListener('click', () => {
  wizard.cancel();
});

// Touchpad fallback (streams over the same UDP hand channel)
const activeTouches = new Map();
function emitTouchpadHand(clientX, clientY, isGather) {
  const rect = touchpad.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  const y = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
  rtc?.sendHand(
    {
      t: 'h',
      s: 0,
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
      z: isGather ? 0.65 : 0.45,
      st: isGather ? 'g' : 'o',
      j: null,
    },
    'tv',
  );
}

touchpad.addEventListener('pointerdown', (e) => {
  touchpad.setPointerCapture(e.pointerId);
  activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  emitTouchpadHand(e.clientX, e.clientY, activeTouches.size >= 2);
});

touchpad.addEventListener('pointermove', (e) => {
  if (!activeTouches.has(e.pointerId)) return;
  activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  emitTouchpadHand(e.clientX, e.clientY, activeTouches.size >= 2);
});

touchpad.addEventListener('pointerup', (e) => {
  activeTouches.delete(e.pointerId);
});

touchpad.addEventListener('pointercancel', (e) => {
  activeTouches.delete(e.pointerId);
});

async function init() {
  let info = null;
  try {
    info = await fetchServerInfo();
  } catch {}
  const urlRoom = getRoomFromUrl();
  const room = urlRoom || info?.defaultRoom || 'ZTDR';
  if (urlRoom) setRoomInUrl(room);
  roomBadge.textContent = `Room ${room}`;

  wizard.setFacingMode(facingMode);
  updateDensityUi();
  updateCamButtons();

  rtc = new RtcRoomClient({
    role: 'phone',
    room,
    name: 'Phone Hand Cam',
    onEvent: (_peer, msg) => {
      if (msg?.type === 'settings-sync' && msg.density && DENSITY_PRESETS[msg.density]) {
        currentDensityId = msg.density;
        updateDensityUi();
      }
    },
    onPeersChange: (peers) => {
      const tv = peers.find((p) => p.role === 'tv');
      if (tv?.handOpen) {
        tvDot.className = 'dot ok';
        tvStatus.textContent = 'TV UDP Connected';
        latestRttMs = tv.rttMs;
      } else if (tv) {
        tvDot.className = 'dot warn';
        tvStatus.textContent = 'Connecting WebRTC...';
      } else {
        tvDot.className = 'dot warn';
        tvStatus.textContent = 'Waiting for TV...';
        latestRttMs = null;
      }
    },
  });
  rtc.connect();
}

init();
