import { HandTracker } from '../shared/hand-tracker.js';
import {
  fetchServerInfo,
  getRoomFromUrl,
  setRoomInUrl,
} from '../shared/protocol.js';
import { RtcRoomClient } from '../shared/rtc.js';
import { VisionHandFilter } from '../shared/vision-filter.js';

const roomBadge = document.getElementById('roomBadge');
const tvDot = document.getElementById('tvDot');
const tvStatus = document.getElementById('tvStatus');
const patronusToggleBtn = document.getElementById('patronusToggleBtn');
const openTvLink = document.getElementById('openTvLink');
const mousePad = document.getElementById('mousePad');
const camVideo = document.getElementById('camVideo');
const previewCanvas = document.getElementById('previewCanvas');
const startWebcamBtn = document.getElementById('startWebcamBtn');
const resetDustBtn = document.getElementById('resetDustBtn');

let rtc = null;
let patronusEnabled = true;
let mouseDown = false;

const filter = new VisionHandFilter({ mirrorX: true, useBottomCenterPreset: false });
const tracker = new HandTracker({
  videoEl: camVideo,
  canvasEl: previewCanvas,
  filter,
  facingMode: 'user',
  maxHands: 1,
  idealWidth: 320,
  idealHeight: 240,
  onResult: ({ hands }) => {
    for (const h of hands) {
      rtc?.sendHand(
        {
          t: 'h',
          s: h.slot,
          x: h.x,
          y: h.y,
          z: h.z,
          st: h.state === 'gather' ? 'g' : 'o',
          j: h.joints,
        },
        'tv',
      );
      if (h.flickUp && patronusEnabled) {
        rtc?.sendEvent({ type: 'patronus', x: h.x, y: h.y }, 'tv');
      }
    }
  },
});

function updatePatronusUi() {
  patronusToggleBtn.textContent = patronusEnabled ? 'Patronus: ON' : 'Patronus: OFF';
  patronusToggleBtn.classList.toggle('btn-active', patronusEnabled);
}

patronusToggleBtn.addEventListener('click', () => {
  patronusEnabled = !patronusEnabled;
  updatePatronusUi();
  rtc?.sendEvent({ type: 'settings-sync', patronusEnabled }, 'tv');
});

resetDustBtn.addEventListener('click', () => {
  rtc?.sendEvent({ type: 'reset-dust' }, 'tv');
});

startWebcamBtn.addEventListener('click', async () => {
  if (tracker.running) {
    tracker.stop();
    startWebcamBtn.textContent = 'Start Webcam';
    return;
  }
  try {
    await tracker.start('user');
    startWebcamBtn.textContent = 'Stop Webcam';
  } catch (err) {
    alert(err.message || 'Unable to start webcam');
  }
});

function sendMouseHand(e) {
  const rect = mousePad.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
  const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
  rtc?.sendHand(
    {
      t: 'h',
      s: 0,
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
      z: mouseDown ? 0.65 : 0.45,
      st: mouseDown ? 'g' : 'o',
      j: null,
    },
    'tv',
  );
}

mousePad.addEventListener('pointerdown', (e) => {
  mouseDown = true;
  sendMouseHand(e);
});
mousePad.addEventListener('pointermove', (e) => {
  sendMouseHand(e);
});
window.addEventListener('pointerup', () => {
  mouseDown = false;
});
mousePad.addEventListener('dblclick', (e) => {
  if (!patronusEnabled) return;
  const rect = mousePad.getBoundingClientRect();
  const x = (e.clientX - rect.left) / Math.max(1, rect.width);
  const y = (e.clientY - rect.top) / Math.max(1, rect.height);
  rtc?.sendEvent({ type: 'patronus', x, y }, 'tv');
});

async function init() {
  let info = null;
  try {
    info = await fetchServerInfo();
  } catch {}
  const room = getRoomFromUrl() || info?.defaultRoom || 'DUST';
  setRoomInUrl(room);
  roomBadge.textContent = `Room ${room}`;
  openTvLink.href = `/tv?room=${room}`;
  updatePatronusUi();

  rtc = new RtcRoomClient({
    role: 'laptop',
    room,
    name: 'Laptop Hub',
    onEvent: (_peer, msg) => {
      if (msg?.type === 'settings-sync' && typeof msg.patronusEnabled === 'boolean') {
        patronusEnabled = msg.patronusEnabled;
        updatePatronusUi();
      }
    },
    onPeersChange: (peers) => {
      const tv = peers.find((p) => p.role === 'tv');
      if (tv?.handOpen) {
        tvDot.className = 'dot ok';
        tvStatus.textContent = `TV UDP Connected (${tv.rttMs ?? '--'}ms)`;
      } else if (tv) {
        tvDot.className = 'dot warn';
        tvStatus.textContent = 'Connecting WebRTC...';
      } else {
        tvDot.className = 'dot warn';
        tvStatus.textContent = 'Waiting for TV...';
      }
    },
  });
  rtc.connect();
}

init();
