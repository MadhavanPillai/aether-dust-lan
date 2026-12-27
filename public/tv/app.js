import { AetherAudio } from '../shared/audio.js';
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
const densitySelect = document.getElementById('densitySelect');
const patronusToggleBtn = document.getElementById('patronusToggleBtn');
const soundToggleBtn = document.getElementById('soundToggleBtn');
const qrBtn = document.getElementById('qrBtn');
const fullscreenBtn = document.getElementById('fullscreenBtn');

const welcomeOverlay = document.getElementById('welcomeOverlay');
const enterTvBtn = document.getElementById('enterTvBtn');
const enterMutedBtn = document.getElementById('enterMutedBtn');

const qrModal = document.getElementById('qrModal');
const closeQrBtn = document.getElementById('closeQrBtn');
const qrContainer = document.getElementById('qrContainer');
const qrRoomCode = document.getElementById('qrRoomCode');
const qrUrlText = document.getElementById('qrUrlText');

const audio = new AetherAudio();
const physics = new StardustPhysics(DENSITY_PRESETS.medium.count);
const renderer = new AetherRenderer(glCanvas, overlayCanvas);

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
  }, 4500);
}

function updatePatronusUi() {
  const on = physics.patronusEnabled;
  patronusToggleBtn.textContent = on ? 'Patronus: ON' : 'Patronus: OFF';
  patronusToggleBtn.classList.toggle('btn-active', on);
}

function updateSoundUi() {
  const active = !audio.muted && audio.isUnlocked();
  soundToggleBtn.textContent = audio.muted ? 'Sound: OFF' : active ? 'Sound: ON' : 'Tap for Sound';
  soundToggleBtn.classList.toggle('btn-gold-active', !audio.muted);
}

function setPatronusEnabled(enabled, broadcast = true) {
  physics.setPatronusEnabled(enabled);
  updatePatronusUi();
  if (broadcast && rtc) {
    rtc.sendEvent({ type: 'settings-sync', patronusEnabled: physics.patronusEnabled });
  }
}

function triggerPatronus(nx = 0.5, ny = 0.5) {
  if (!physics.patronusEnabled) return;
  const fired = physics.castPatronus(nx, ny);
  if (fired) {
    audio.playPatronusCast();
  }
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

// TV remote support: Enter / OK / Space unlocks sound when welcome overlay is visible
window.addEventListener('keydown', (e) => {
  wakeHud();
  if (!welcomeOverlay.classList.contains('hidden')) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'OK') {
      e.preventDefault();
      enterExperience(false);
    }
    return;
  }

  if (e.code === 'Space') {
    e.preventDefault();
    triggerPatronus(0.5, 0.5);
  } else if (e.key === 'p' || e.key === 'P') {
    setPatronusEnabled(!physics.patronusEnabled, true);
  } else if (e.key === 'm' || e.key === 'M') {
    audio.setMuted(!audio.muted);
    if (!audio.muted) audio.unlock();
    updateSoundUi();
  }
});

patronusToggleBtn.addEventListener('click', () => {
  setPatronusEnabled(!physics.patronusEnabled, true);
  wakeHud();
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

densitySelect.addEventListener('change', () => {
  const preset = DENSITY_PRESETS[densitySelect.value] || DENSITY_PRESETS.medium;
  physics.resize(preset.count);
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

glCanvas.addEventListener('dblclick', (e) => {
  const rect = glCanvas.getBoundingClientRect();
  const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
  const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
  triggerPatronus(nx, ny);
});

window.addEventListener('resize', () => renderer.resize());

// Receive high-frequency UDP hand packets from Phone / Laptop controllers
function onRemoteHandPacket(peer, msg) {
  if (!msg || msg.t !== 'h') return;
  const key = `${peer.peerId}:${msg.s ?? 0}`;
  const now = performance.now();
  const target = mapNormalizedHandTo3D(msg.x, msg.y, msg.z ?? 0.5);

  let entry = remoteHands.get(key);
  if (!entry) {
    entry = {
      x: target.x,
      y: target.y,
      z: target.z,
      tx: target.x,
      ty: target.y,
      tz: target.z,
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
    entry.state = msg.st === 'g' ? 'gather' : 'open';
    if (Array.isArray(msg.j)) entry.joints = msg.j;
    entry.updatedAt = now;
  }
}

function onRemoteEvent(peer, msg) {
  if (!msg) return;
  if (msg.type === 'patronus') {
    triggerPatronus(msg.x ?? 0.5, msg.y ?? 0.5);
  } else if (msg.type === 'settings-sync') {
    if (typeof msg.patronusEnabled === 'boolean') {
      setPatronusEnabled(msg.patronusEnabled, false);
    }
    if (msg.density && DENSITY_PRESETS[msg.density]) {
      densitySelect.value = msg.density;
      physics.resize(DENSITY_PRESETS[msg.density].count);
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
      defaultRoom: 'DUST',
      urls: { phone: `${window.location.origin}/phone?room=DUST` },
    };
  }

  activeRoom = getRoomFromUrl() || serverInfo.defaultRoom || 'DUST';
  setRoomInUrl(activeRoom);
  roomPill.textContent = `Room: ${activeRoom}`;
  qrRoomCode.textContent = activeRoom;

  const phoneUrl = serverInfo.urls?.phone
    ? serverInfo.urls.phone.replace(/room=[^&]+/, `room=${activeRoom}`)
    : `${window.location.origin}/phone?room=${activeRoom}`;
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
    onEvent: onRemoteEvent,
    onPeersChange: (peers) => {
      const controllers = peers.filter((p) => p.role === 'phone' || p.role === 'laptop');
      const liveUdp = controllers.filter((p) => p.handOpen);
      if (liveUdp.length > 0) {
        connDot.className = 'dot ok';
        connText.textContent = `${liveUdp.length} Camera UDP Live`;
        const rtt = liveUdp.find((p) => p.rttMs != null)?.rttMs;
        if (rtt != null) latestRttMs = rtt;
        // Sync current Patronus toggle state to newly connected controllers
        rtc.sendEvent({ type: 'settings-sync', patronusEnabled: physics.patronusEnabled });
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
}

// Main 60 FPS animation loop
let lastFrameMs = performance.now();
let fpsFrames = 0;
let fpsLastSec = performance.now();
let currentFps = 60;

function tick(now) {
  requestAnimationFrame(tick);

  const dt = Math.min(0.04, Math.max(0.004, (now - lastFrameMs) / 1000));
  lastFrameMs = now;

  fpsFrames += 1;
  if (now - fpsLastSec >= 1000) {
    currentFps = fpsFrames;
    fpsFrames = 0;
    fpsLastSec = now;
    const rttLabel = latestRttMs != null ? `${latestRttMs}ms` : '--';
    perfPill.textContent = `${currentFps} FPS · UDP ${rttLabel}`;
  }

  // Gather active 3D hands (smoothly interpolating UDP targets)
  const activeHands = [];
  const lerpFactor = 1 - Math.exp(-26 * dt);

  for (const [key, h] of remoteHands.entries()) {
    if (now - h.updatedAt > 450) {
      remoteHands.delete(key);
      continue;
    }
    const prevX = h.x;
    const prevY = h.y;
    const prevZ = h.z;
    h.x += (h.tx - h.x) * lerpFactor;
    h.y += (h.ty - h.y) * lerpFactor;
    h.z += (h.tz - h.z) * lerpFactor;
    h.vx = (h.x - prevX) / dt;
    h.vy = (h.y - prevY) / dt;
    h.vz = (h.z - prevZ) / dt;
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

  const telemetry = physics.step(dt, activeHands);
  audio.updateDragSound(
    telemetry.dragSpeed,
    telemetry.stirredEnergy,
    telemetry.panX,
    telemetry.isGathering,
  );

  renderer.render(physics, activeHands, calibrationState);
}

updatePatronusUi();
updateSoundUi();
initNetwork();
requestAnimationFrame(tick);
