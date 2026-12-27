// Unordered, fire-and-forget UDP-like WebRTC DataChannel for fluent 60Hz hand tracking
export const HAND_CHANNEL_NAME = 'hand';
export const HAND_CHANNEL_OPTIONS = {
  ordered: false,
  maxRetransmits: 0,
};

// Ordered, reliable WebRTC DataChannel for discrete state/calibration/settings events
export const EVENTS_CHANNEL_NAME = 'events';
export const EVENTS_CHANNEL_OPTIONS = {
  ordered: true,
};

export const HAND_COLORS = [
  '#7ee0ff', // P1 Ice Cyan
  '#9be8ff', // P2 Silvery Blue
  '#5ec8db', // P3 Ethereal Teal
  '#d4f4ff', // P4 Starlight White
];

export const DENSITY_PRESETS = {
  low: { id: 'low', label: 'Low (12k)', count: 12000 },
  medium: { id: 'medium', label: 'Medium (24k)', count: 24000 },
  high: { id: 'high', label: 'High (40k)', count: 40000 },
  ultra: { id: 'ultra', label: 'Ultra (60k)', count: 60000 },
};

export function getHandColor(slot) {
  if (!slot || slot < 1) return HAND_COLORS[0];
  return HAND_COLORS[(slot - 1) % HAND_COLORS.length];
}

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function getRoomFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return normalizeRoomCode(params.get('room') || '');
}

export function setRoomInUrl(room) {
  const url = new URL(window.location.href);
  url.searchParams.set('room', room);
  window.history.replaceState({}, '', url.toString());
}

export async function fetchServerInfo() {
  const res = await fetch('/api/info', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to fetch /api/info (${res.status})`);
  return res.json();
}

export function buildWsUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export function shouldConnectRoles(myRole, otherRole) {
  if (myRole === 'tv') return otherRole === 'laptop' || otherRole === 'phone';
  if (myRole === 'laptop') return otherRole === 'tv' || otherRole === 'phone';
  if (myRole === 'phone') return otherRole === 'tv' || otherRole === 'laptop';
  return false;
}
