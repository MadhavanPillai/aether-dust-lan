import { getProjectedScreenQuad } from './screen-calibration.js';
import { VisionHandFilter } from './vision-filter.js';

const MEDIAPIPE_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MEDIAPIPE_WASM = `${MEDIAPIPE_CDN}/wasm`;
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/**
 * Low-resolution Mobile & Desktop MediaPipe HandLandmarker wrapper.
 * - Captures at low resolution (320x240 default, or 256x192 ultra-fast) for fluent FPS.
 * - Supports instant front ('user', mirrored) and back ('environment', unmirrored) switching.
 * - Requests Screen Wake Lock while active so the phone stays awake below the TV.
 */
export class HandTracker {
  constructor({
    videoEl,
    canvasEl,
    filter,
    facingMode = 'user',
    maxHands = 1,
    idealWidth = 320,
    idealHeight = 240,
    onResult = () => {},
    onStatus = () => {},
  }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.filter = filter;
    this.facingMode = facingMode;
    this.maxHands = Math.max(1, Math.min(2, maxHands));
    this.idealWidth = idealWidth;
    this.idealHeight = idealHeight;
    this.wideAngle = true;
    this.onResult = onResult;
    this.onStatus = onStatus;

    this.secondaryFilter = new VisionHandFilter({
      mirrorX: filter.mirrorX,
      useBottomCenterPreset: false,
    });
    this.secondaryFilter.setCalibration(filter.calibration);

    this.landmarker = null;
    this.stream = null;
    this.wakeLock = null;
    this.running = false;
    this.rafId = null;
    this.lastVideoTime = -1;
    this.frameCounter = 0;
    this.fpsCounter = { frames: 0, lastSec: performance.now(), fps: 0 };
    this.inferMs = 0;
    this.calibrationOverlay = null;
  }

  async setWideAngle(enabled) {
    this.wideAngle = Boolean(enabled);
    if (this.stream) {
      await this.applyWideAngleZoom(this.stream);
    }
  }

  async applyWideAngleZoom(stream) {
    try {
      const track = stream?.getVideoTracks?.()[0];
      if (!track?.getCapabilities || !track?.applyConstraints) return false;
      const caps = track.getCapabilities();
      if (caps?.zoom && typeof caps.zoom.min === 'number') {
        const targetZoom = this.wideAngle ? caps.zoom.min : Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1.0));
        await track.applyConstraints({ advanced: [{ zoom: targetZoom }] });
        return true;
      }
    } catch {
      // Device/browser does not expose optical zoom constraints
    }
    return false;
  }

  setCalibrationOverlay(state) {
    this.calibrationOverlay = state;
  }

  setMaxHands(count) {
    this.maxHands = Math.max(1, Math.min(2, Number(count) || 1));
    if (this.landmarker?.setOptions) {
      this.landmarker.setOptions({ numHands: this.maxHands }).catch(() => {});
    }
  }

  async setResolution(width, height) {
    this.idealWidth = width;
    this.idealHeight = height;
    if (this.running) {
      await this.start(this.facingMode);
    }
  }

  syncSecondaryFilter() {
    this.secondaryFilter.configure({ mirrorX: this.filter.mirrorX });
    this.secondaryFilter.setCalibration(this.filter.calibration);
  }

  async initModel() {
    if (this.landmarker) return;
    this.onStatus('Loading MediaPipe Hand Tracker...');
    const visionModule = await import(`${MEDIAPIPE_CDN}/vision_bundle.mjs`);
    const { FilesetResolver, HandLandmarker } = visionModule;
    const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);

    const createWithDelegate = (delegate) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate,
        },
        runningMode: 'VIDEO',
        numHands: this.maxHands,
        minHandDetectionConfidence: 0.45,
        minHandPresenceConfidence: 0.4,
        minTrackingConfidence: 0.4,
      });

    try {
      this.landmarker = await createWithDelegate('GPU');
    } catch {
      this.onStatus('Switching to CPU hand tracker...');
      this.landmarker = await createWithDelegate('CPU');
    }
  }

  async acquireWakeLock() {
    try {
      if (navigator.wakeLock?.request) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      // Optional on unsupported browsers
    }
  }

  async releaseWakeLock() {
    try {
      if (this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch {
      // Ignore
    }
  }

  async start(facingMode = this.facingMode) {
    this.stop();
    this.facingMode = facingMode;
    this.filter.configure({ mirrorX: facingMode === 'user' });
    this.syncSecondaryFilter();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        'Camera API unavailable. Open over HTTPS (npm start) so mobile browsers allow camera access.',
      );
    }

    await this.initModel();

    this.onStatus(
      `Starting ${facingMode === 'user' ? 'front' : 'back'} camera (${this.idealWidth}x${this.idealHeight})...`,
    );

    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: this.idealWidth, max: 480 },
        height: { ideal: this.idealHeight, max: 360 },
        frameRate: { ideal: 30, max: 60 },
      },
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode, width: { ideal: this.idealWidth }, height: { ideal: this.idealHeight } },
      });
    }

    if (facingMode === 'environment') {
      await this.applyWideAngleZoom(this.stream);
    }

    this.videoEl.srcObject = this.stream;
    this.videoEl.playsInline = true;
    this.videoEl.muted = true;
    await this.videoEl.play();

    this.canvasEl.width = this.videoEl.videoWidth || this.idealWidth;
    this.canvasEl.height = this.videoEl.videoHeight || this.idealHeight;

    await this.acquireWakeLock();
    this.running = true;
    this.lastVideoTime = -1;
    this.filter.resetTracking();
    this.secondaryFilter.resetTracking();

    const actualW = this.videoEl.videoWidth || this.idealWidth;
    const actualH = this.videoEl.videoHeight || this.idealHeight;
    this.onStatus(
      `${facingMode === 'user' ? 'Front' : 'Back'} cam live (${actualW}x${actualH})`,
    );
    this.loop();
  }

  async flipCamera() {
    const next = this.facingMode === 'user' ? 'environment' : 'user';
    await this.start(next);
    return next;
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.releaseWakeLock();
  }

  loop() {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(() => this.loop());

    const video = this.videoEl;
    if (!video || video.readyState < 2 || !this.landmarker) return;
    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;

    const tFrame = performance.now();
    let detection;
    try {
      detection = this.landmarker.detectForVideo(video, tFrame);
    } catch {
      return;
    }
    const tInferDone = performance.now();
    this.inferMs = tInferDone - tFrame;

    this.fpsCounter.frames += 1;
    if (tFrame - this.fpsCounter.lastSec >= 1000) {
      this.fpsCounter.fps = this.fpsCounter.frames;
      this.fpsCounter.frames = 0;
      this.fpsCounter.lastSec = tFrame;
    }

    this.syncSecondaryFilter();

    const landmarksList = detection?.landmarks || [];
    const hands = [];

    if (landmarksList.length > 0) {
      const h0 = this.filter.update(landmarksList[0], tFrame);
      if (h0) hands.push({ slot: 0, ...h0 });
    } else {
      this.filter.resetTracking();
    }

    if (this.maxHands > 1 && landmarksList.length > 1) {
      const h1 = this.secondaryFilter.update(landmarksList[1], tFrame);
      if (h1) hands.push({ slot: 1, ...h1 });
    } else {
      this.secondaryFilter.resetTracking();
    }

    // Throttle local preview canvas redraw to every 2nd frame to keep mobile tracking smooth
    this.frameCounter += 1;
    if (this.frameCounter % 2 === 0 || this.calibrationOverlay?.active) {
      this.drawPreview(landmarksList, hands);
    }

    this.onResult({
      hands,
      fps: this.fpsCounter.fps,
      inferMs: Math.round(this.inferMs),
      tFrame,
      tInferDone,
      width: video.videoWidth || this.idealWidth,
      height: video.videoHeight || this.idealHeight,
      resolution: `${video.videoWidth}x${video.videoHeight}`,
      facingMode: this.facingMode,
    });
  }

  drawPreview(landmarksList, hands) {
    const ctx = this.ctx;
    const w = this.canvasEl.width;
    const h = this.canvasEl.height;
    const mirror = this.facingMode === 'user';

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    if (mirror) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.videoEl, 0, 0, w, h);
    ctx.restore();

    // Draw calibrated TV screen trapezoid boundary
    const quad = getProjectedScreenQuad(this.filter.calibration);
    if (quad) {
      ctx.save();
      ctx.strokeStyle = 'rgba(122, 228, 255, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(quad[0].x * w, quad[0].y * h);
      for (let i = 1; i < 4; i++) {
        ctx.lineTo(quad[i].x * w, quad[i].y * h);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // Draw tracked skeleton overlay
    for (let idx = 0; idx < landmarksList.length; idx++) {
      const lm = landmarksList[idx];
      const hand = hands[idx];
      const color = hand?.state === 'gather' ? '#f8d07a' : '#7ae4ff';

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      for (const [a, b] of HAND_CONNECTIONS) {
        const ax = (mirror ? 1 - lm[a].x : lm[a].x) * w;
        const ay = lm[a].y * h;
        const bx = (mirror ? 1 - lm[b].x : lm[b].x) * w;
        const by = lm[b].y * h;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < lm.length; i++) {
        const px = (mirror ? 1 - lm[i].x : lm[i].x) * w;
        const py = lm[i].y * h;
        ctx.beginPath();
        ctx.arc(px, py, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
