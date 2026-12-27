import os from 'node:os';

/**
 * Finds the best non-internal IPv4 address for LAN discovery.
 * Prefers RFC1918 Wi-Fi / Ethernet ranges (192.168.x.x, 10.x.x.x, 172.16-31.x.x).
 */
export function getLocalLanIp() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      let score = 0;
      if (info.address.startsWith('192.168.')) score += 30;
      else if (info.address.startsWith('10.')) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(info.address)) score += 15;
      if (/^(en|wl|wi|eth)/i.test(name)) score += 10;
      if (/docker|br-|veth|virbr|tailscale|zt/i.test(name)) score -= 25;
      candidates.push({ address: info.address, name, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address || '127.0.0.1';
}

/**
 * Generates an easy-to-type 4-character room code (excludes ambiguous 0/O/1/I).
 */
export function generateRoomCode(length = 4) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < length; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}
