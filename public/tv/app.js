import { AetherAudio } from '../shared/audio.js';
import { CSV_HEADER, TvLatencyProfiler } from '../shared/latency-profiler.js';
import {
  DENSITY_PRESETS,
  fetchServerInfo,
  getRoomFromUrl,
  setRoomInUrl,
} from '../shared/protocol.js';
import { RtcRoomClient } from '../shared/rtc.js';
import { StardustPhysics, mapNormalizedHandTo3D } from './engine/physics.js';
import { AetherRenderer } from './engine/renderer.js';

const glCanvas = document.getElementById('glCanvas');
const overlayCanvas = document.getElementById('overlayCanvas');
const tvHud = document.getElementById('tvHud');
const connDot = document.getElementById('connDot');
const connText = document.getElementById('connText');
const roomPill = document.getElementById('roomPill');
const perfPill = document.getElementById('perfPill');
const densityBtns = Array.from(document.querySelectorAll('.density-btn'));
const soundToggleBtn = document.getElementById('soundToggleBtn');
const qrBtn = document.getElementById('qrBtn');
const fullscreenBtn = document.getElementById('fullscreenBtn');
const latencyHud = document.getElementById('latencyHud');
const latencyHudBody = document.getElementById('latencyHudBody');

const welcomeOverlay = document.getElementById('welcomeOverlay');
const enterTvBtn = document.getElementById('enterTvBtn');
const enterMutedBtn = document.getElementById('enterMutedBtn');

const qrModal = document.getElementById('qrModal');
const closeQrBtn = document.getElementById('closeQrBtn');
const qrContainer = document.getElementById('qrContainer');
const qrRoomCode = document.getElementById('qrRoomCode');
const qrUrlText = document.getElementById('qrUrlText');

let currentDensityId = 'medium';
const audio = new AetherAudio();
const physics = new StardustPhysics(DENSITY_PRESETS[currentDensityId].count);
const renderer = new AetherRenderer(glCanvas, overlayCanvas);
const tvProfiler = new TvLatencyProfiler(60);

let debugHudVisible = new URLSearchParams(window.location.search).get('debug') === '1';
let csvHeaderLogged = false;
let lastHudDrawMs = 0;

function setDebugHudVisible(visible) {
  debugHudVisible = Boolean(visible);
  latencyHud?.classList.toggle('hidden', !debugHudVisible);
  if (debugHudVisible) renderLatencyHud();
}

function renderLatencyHud() {
  if (!debugHudVisible || !latencyHudBody) return;
  const s = tvProfiler.getSnapshot();
  latencyHudBody.textContent = [
    `Mobile Cam  : ${s.mobileFps.toFixed(1)} FPS (${s.mobileRes})`,
    `MediaPipe   : ${s.inferAvgMs.toFixed(1)} ms avg / ${s.inferP95Ms.toFixed(1)} ms p95`,
    `Post-Proc   : ${s.postAvgMs.toFixed(1)} ms avg`,
    `UDP 1-Way   : ${s.transitAvgMs.toFixed(1)} ms avg / ${s.transitMaxMs.toFixed(1)} ms max`,
    `Dropped Seq : ${s.droppedSeq}`,
    `Recv->rAF   : ${s.recvToRenderMs.toFixed(1)} ms`,
    `TV Render   : ${s.renderMs.toFixed(1)} ms (${s.tvFps.toFixed(1)} FPS)`,
    `--------------------------------`,
    `Est. Total  : ${s.totalEstMs.toFixed(1)} ms`,
  ].join('\n');
}

// Tracked remote hands (keyed by `${peerId}:${slot}`) with smooth UDP interpolation
const remoteHands = new Map();
let localPointerHand = null;
let calibrationState = null;
let rtc = null;
let serverInfo = null;
let activeRoom = '';
let latestRttMs = null;

// HUD auto-fade timer so TV screen stays clean
let hudFadeTimer = null;
function wakeHud() {
  tvHud.classList.remove('hud-faded');
  clearTimeout(hudFadeTimer);
  hudFadeTimer = setTimeout(() => {
    if (welcomeOverlay.classList.contains('hidden') && qrModal.classList.contains('hidden')) {
      tvHud.classList.add('hud-faded');
    }
  }, 5500);
}

function updateDensityUi() {
  for (const btn of densityBtns) {
    btn.classList.toggle('btn-active', btn.dataset.density === currentDensityId);
  }
}

function setDensity(densityId, broadcast = true) {
  const preset = DENSITY_PRESETS[densityId];
  if (!preset) return;
  currentDensityId = preset.id;
  physics.resize(preset.count);
  updateDensityUi();
  if (broadcast && rtc) {
    rtc.sendEvent({ type: 'settings-sync', density: currentDensityId });
  }
}

function updateSoundUi() {
  const active = !audio.muted && audio.isUnlocked();
  soundToggleBtn.textContent = audio.muted ? 'Sound: OFF' : active ? 'Sound: ON' : 'Tap for Sound';
  soundToggleBtn.classList.toggle('btn-gold-active', !audio.muted);
}

async function enterExperience(muted) {
  welcomeOverlay.classList.add('hidden');
  audio.setMuted(muted);
  if (!muted) {
    await audio.unlock();
    audio.playUnlockChime();
  }
  updateSoundUi();
  wakeHud();
}

enterTvBtn.addEventListener('click', () => enterExperience(false));
enterMutedBtn.addEventListener('click', () => enterExperience(true));

for (const btn of densityBtns) {
  btn.addEventListener('click', () => {
    setDensity(btn.dataset.density, true);
    wakeHud();
  });
}

// TV remote support: Enter / OK / Space unlocks sound when welcome overlay is visible
window.addEventListener('keydown', (e) => {
  wakeHud();
  if (e.key === 'd' || e.key === 'D') {
    setDebugHudVisible(!debugHudVisible);
    return;
  }
  if (!welcomeOverlay.classList.contains('hidden')) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'OK') {
      e.preventDefault();
      enterExperience(false);
    }
    return;
  }

  if (e.key === 'm' || e.key === 'M') {
    audio.setMuted(!audio.muted);
    if (!audio.muted) audio.unlock();
    updateSoundUi();
  } else if (e.key === '1') {
    setDensity('low', true);
  } else if (e.key === '2') {
    setDensity('medium', true);
  } else if (e.key === '3') {
    setDensity('high', true);
  } else if (e.key === '4') {
    setDensity('ultra', true);
  }
});

soundToggleBtn.addEventListener('click', async () => {
  if (!audio.isUnlocked()) {
    audio.setMuted(false);
    await audio.unlock();
    audio.playUnlockChime();
  } else {
    audio.setMuted(!audio.muted);
  }
  updateSoundUi();
  wakeHud();
});

fullscreenBtn.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});

qrBtn.addEventListener('click', () => {
  qrModal.classList.remove('hidden');
});
closeQrBtn.addEventListener('click', () => {
  qrModal.classList.add('hidden');
  wakeHud();
});

// Direct mouse / touch dragging on TV or Laptop screen for effortless solo testing
let pointerDown = false;
let lastPointerTime = 0;
let lastPointerX = 0.5;
let lastPointerY = 0.5;

function handlePointerMove(clientX, clientY) {
  wakeHud();
  const rect = glCanvas.getBoundingClientRect();
  const nx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  const ny = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
  const now = performance.now();
  const dt = Math.max(0.008, (now - lastPointerTime) / 1000);
  const pos3d = mapNormalizedHandTo3D(nx, ny, pointerDown ? 0.65 : 0.45);
  const prev3d = mapNormalizedHandTo3D(lastPointerX, lastPointerY, 0.45);

  const vx = (pos3d.x - prev3d.x) / dt;
  const vy = (pos3d.y - prev3d.y) / dt;
  const vz = (pos3d.z - prev3d.z) / dt;

  localPointerHand = {
    id: 'local-pointer',
    x: pos3d.x,
    y: pos3d.y,
    z: pos3d.z,
    vx: Math.max(-28, Math.min(28, vx)),
    vy: Math.max(-28, Math.min(28, vy)),
    vz: Math.max(-18, Math.min(18, vz)),
    state: pointerDown ? 'gather' : 'open',
    joints: null,
    updatedAt: now,
  };

  lastPointerX = nx;
  lastPointerY = ny;
  lastPointerTime = now;
}

glCanvas.addEventListener('pointerdown', (e) => {
  pointerDown = true;
  if (!audio.muted && !audio.isUnlocked()) {
    audio.unlock().then(() => updateSoundUi());
  }
  handlePointerMove(e.clientX, e.clientY);
});

window.addEventListener('pointermove', (e) => {
  if (!welcomeOverlay.classList.contains('hidden')) return;
  handlePointerMove(e.clientX, e.clientY);
});

window.addEventListener('pointerup', () => {
  pointerDown = false;
  if (localPointerHand) localPointerHand.state = 'open';
});

window.addEventListener('resize', () => renderer.resize());

// Receive high-frequency UDP hand packets from Phone / Laptop controllers
function onRemoteHandPacket(peer, msg) {
  if (!msg || msg.t !== 'h') return;
  const key = `${peer.peerId}:${msg.s ?? 0}`;
  const now = performance.now();
  tvProfiler.recordHandPacket(peer.peerId, msg, now);
  const target = mapNormalizedHandTo3D(msg.x, msg.y, 0.5);

  // Convert normalized screen velocity (vx, vy) into 3D scene velocity for dead-reckoning
  const tvx = typeof msg.vx === 'number' ? msg.vx * 19.5 : 0;
  const tvy = typeof msg.vy === 'number' ? -msg.vy * 5.0 : 0;
  const tvz = typeof msg.vy === 'number' ? msg.vy * 8.2 : 0;

  let entry = remoteHands.get(key);
  if (!entry) {
    entry = {
      id: key,
      x: target.x,
      y: target.y,
      z: target.z,
      tx: target.x,
      ty: target.y,
      tz: target.z,
      tvx,
      tvy,
      tvz,
      vx: 0,
      vy: 0,
      vz: 0,
      state: msg.st === 'g' ? 'gather' : 'open',
      joints: msg.j || null,
      updatedAt: now,
    };
    remoteHands.set(key, entry);
  } else {
    entry.tx = target.x;
    entry.ty = target.y;
    entry.tz = target.z;
    entry.tvx = tvx;
    entry.tvy = tvy;
    entry.tvz = tvz;
    entry.state = msg.st === 'g' ? 'gather' : 'open';
    if (Array.isArray(msg.j)) entry.joints = msg.j;
    entry.updatedAt = now;
  }
}

function onRemoteEvent(_peer, msg) {
  if (!msg) return;
  if (msg.type === 'settings-sync') {
    if (msg.density && DENSITY_PRESETS[msg.density]) {
      setDensity(msg.density, false);
    }
  } else if (msg.type === 'calibration-state') {
    calibrationState = msg.active ? msg : null;
  } else if (msg.type === 'reset-dust') {
    physics.resetParticles();
  }
}

async function initNetwork() {
  try {
    serverInfo = await fetchServerInfo();
  } catch {
    serverInfo = {
      defaultRoom: 'ZTDR',
      urls: { phone: `${window.location.origin}/phone` },
    };
  }

  const urlRoom = getRoomFromUrl();
  activeRoom = urlRoom || serverInfo.defaultRoom || 'ZTDR';
  if (urlRoom) setRoomInUrl(activeRoom);
  roomPill.textContent = `Room: ${activeRoom}`;
  qrRoomCode.textContent = activeRoom;

  const basePhoneUrl = serverInfo.urls?.phone || `${window.location.origin}/phone`;
  const phoneUrl =
    activeRoom === 'ZTDR'
      ? basePhoneUrl
      : basePhoneUrl.includes('room=')
        ? basePhoneUrl.replace(/room=[^&]+/, `room=${activeRoom}`)
        : `${basePhoneUrl}?room=${activeRoom}`;
  qrUrlText.textContent = phoneUrl;

  try {
    const qrRes = await fetch(`/api/qr?text=${encodeURIComponent(phoneUrl)}`);
    if (qrRes.ok) {
      qrContainer.innerHTML = await qrRes.text();
    }
  } catch {
    // Optional QR preview
  }

  rtc = new RtcRoomClient({
    role: 'tv',
    room: activeRoom,
    name: 'TV Display',
    onHand: onRemoteHandPacket,
    onUdpPong: (_peer, t0, recvNow) => {
      const oneWay = tvProfiler.recordPong(t0, recvNow);
      latestRttMs = Math.max(1, Math.round(oneWay * 2));
    },
    onEvent: onRemoteEvent,
    onPeersChange: (peers) => {
      const controllers = peers.filter((p) => p.role === 'phone' || p.role === 'laptop');
      const liveUdp = controllers.filter((p) => p.handOpen);
      if (liveUdp.length > 0) {
        connDot.className = 'dot ok';
        connText.textContent = `${liveUdp.length} Camera UDP Live`;
        const rtt = liveUdp.find((p) => p.rttMs != null)?.rttMs;
        if (rtt != null) latestRttMs = rtt;
        // Sync current particle density to newly connected controllers
        rtc.sendEvent({ type: 'settings-sync', density: currentDensityId });
      } else if (controllers.length > 0) {
        connDot.className = 'dot warn';
        connText.textContent = 'Connecting WebRTC...';
      } else {
        connDot.className = 'dot warn';
        connText.textContent = 'Waiting for Phone...';
        latestRttMs = null;
      }
    },
  });
  rtc.connect();

  // Send lightweight unordered UDP ping every 1000ms to measure 1-way WebRTC transit lag
  setInterval(() => {
    rtc?.sendHandPing();
  }, 1000);

  // Print periodic 5-second CSV summary to console.log for easy copy-paste profiling
  setInterval(() => {
    if (!debugHudVisible && tvProfiler.packetsReceived === 0) return;
    if (!csvHeaderLogged) {
      console.log(`[AetherLatencyCSV] ${CSV_HEADER}`);
      csvHeaderLogged = true;
    }
    console.log(`[AetherLatencyCSV] ${tvProfiler.formatCsvRow()}`);
  }, 5000);
}

// Main 60 FPS animation loop
let lastFrameMs = performance.now();
let fpsFrames = 0;
let fpsLastSec = performance.now();
let currentFps = 60;

// Critically-damped 2nd-order spring angular frequency (rad/s) for silky C1-continuous hand sync
const SPRING_OMEGA = 17.5;

function tick(now) {
  requestAnimationFrame(tick);

  const frameStartNow = performance.now();
  tvProfiler.onFrameStart(frameStartNow);

  const dt = Math.min(0.036, Math.max(0.004, (now - lastFrameMs) / 1000));
  lastFrameMs = now;

  fpsFrames += 1;
  if (now - fpsLastSec >= 1000) {
    currentFps = fpsFrames;
    fpsFrames = 0;
    fpsLastSec = now;
    const rttLabel = latestRttMs != null ? `${latestRttMs}ms` : '--';
    perfPill.textContent = `${currentFps} FPS · UDP ${rttLabel}`;
  }

  // Advance remote hands with critically-damped spring + bounded velocity dead-reckoning
  const activeHands = [];
  const expTerm = Math.exp(-SPRING_OMEGA * dt);

  for (const [key, h] of remoteHands.entries()) {
    const ageMs = now - h.updatedAt;
    if (ageMs > 500) {
      remoteHands.delete(key);
      continue;
    }

    // Gentle dead-reckoning up to 55ms bridges 15-25 FPS mobile packets seamlessly
    const leadSec = Math.min(0.055, ageMs / 1000);
    const goalX = h.tx + h.tvx * leadSec;
    const goalY = h.ty + h.tvy * leadSec;
    const goalZ = h.tz + h.tvz * leadSec;

    // Exact analytical critically-damped spring update (zero overshoot, C1-smooth velocity)
    const dx = h.x - goalX;
    const dy = h.y - goalY;
    const dz = h.z - goalZ;

    const tx = (h.vx + SPRING_OMEGA * dx) * dt;
    const ty = (h.vy + SPRING_OMEGA * dy) * dt;
    const tz = (h.vz + SPRING_OMEGA * dz) * dt;

    h.x = goalX + (dx + tx) * expTerm;
    h.y = goalY + (dy + ty) * expTerm;
    h.z = goalZ + (dz + tz) * expTerm;

    h.vx = (h.vx - SPRING_OMEGA * tx) * expTerm;
    h.vy = (h.vy - SPRING_OMEGA * ty) * expTerm;
    h.vz = (h.vz - SPRING_OMEGA * tz) * expTerm;

    activeHands.push(h);
  }

  if (localPointerHand) {
    if (now - localPointerHand.updatedAt > 300) {
      localPointerHand.vx *= 0.85;
      localPointerHand.vy *= 0.85;
      localPointerHand.vz *= 0.85;
    }
    if (now - localPointerHand.updatedAt > 2600 && !pointerDown) {
      localPointerHand = null;
    } else {
      activeHands.push(localPointerHand);
    }
  }

  const renderStart = performance.now();
  const telemetry = physics.step(dt, activeHands);
  audio.updateDragSound(
    telemetry.dragSpeed,
    telemetry.stirredEnergy,
    telemetry.panX,
    telemetry.isGathering,
  );

  renderer.render(physics, activeHands, calibrationState);
  tvProfiler.recordRenderDuration(performance.now() - renderStart);

  if (debugHudVisible && frameStartNow - lastHudDrawMs >= 250) {
    lastHudDrawMs = frameStartNow;
    renderLatencyHud();
  }
}

setDebugHudVisible(debugHudVisible);
updateDensityUi();
updateSoundUi();
initNetwork();
requestAnimationFrame(tick);
