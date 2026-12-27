import crypto from 'node:crypto';
import { normalizeRoomCode } from './network.js';

const VALID_ROLES = new Set(['tv', 'laptop', 'phone']);
export const MAX_PLAYERS = 4;

/**
 * Lightweight room-scoped WebRTC signaling hub.
 * Tracks peers by room, assigns controller slots, and relays SDP/ICE messages.
 */
export class SignalingHub {
  constructor() {
    /** @type {Map<string, Map<string, { peerId: string, role: string, name: string, playerSlot: number | null, ws: any }>>} */
    this.rooms = new Map();
  }

  attach(wss) {
    wss.on('connection', (ws) => {
      let currentRoom = null;
      let currentPeerId = null;

      ws.isAlive = true;
      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          this.send(ws, { type: 'error', message: 'Invalid JSON payload' });
          return;
        }

        if (msg.type === 'join') {
          if (currentRoom && currentPeerId) {
            this.removePeer(currentRoom, currentPeerId);
          }

          const room = normalizeRoomCode(msg.room);
          const role = VALID_ROLES.has(msg.role) ? msg.role : 'phone';
          if (!room) {
            this.send(ws, { type: 'error', message: 'Room code is required' });
            return;
          }

          const peerId = `${role}-${crypto.randomBytes(3).toString('hex')}`;
          const roomMap = this.getOrCreateRoom(room);
          const playerSlot = role === 'tv' ? null : this.allocatePlayerSlot(roomMap);
          if (role !== 'tv' && playerSlot === null) {
            this.send(ws, {
              type: 'error',
              message: `Room ${room} is full (max ${MAX_PLAYERS} controllers).`,
            });
            return;
          }
          const defaultName =
            role === 'laptop'
              ? `Laptop Hub P${playerSlot}`
              : role === 'phone'
                ? `Phone P${playerSlot}`
                : 'TV Display';
          const name = String(msg.name || defaultName).trim().slice(0, 28) || defaultName;

          const existingPeers = Array.from(roomMap.values()).map((p) => this.serializePeer(p));
          const peer = { peerId, role, name, playerSlot, ws };
          roomMap.set(peerId, peer);

          currentRoom = room;
          currentPeerId = peerId;

          this.send(ws, {
            type: 'welcome',
            peerId,
            role,
            name,
            room,
            playerSlot,
            peers: existingPeers,
          });

          this.broadcast(room, peerId, {
            type: 'peer-joined',
            peer: this.serializePeer(peer),
          });
          return;
        }

        if (msg.type === 'signal') {
          if (!currentRoom || !currentPeerId) return;
          const roomMap = this.rooms.get(currentRoom);
          if (!roomMap) return;
          const target = roomMap.get(msg.to);
          if (!target) return;
          this.send(target.ws, {
            type: 'signal',
            from: currentPeerId,
            data: msg.data,
          });
          return;
        }

        if (msg.type === 'ping') {
          this.send(ws, { type: 'pong', ts: msg.ts || Date.now() });
        }
      });

      ws.on('close', () => {
        if (currentRoom && currentPeerId) {
          this.removePeer(currentRoom, currentPeerId);
          currentRoom = null;
          currentPeerId = null;
        }
      });
    });

    const heartbeat = setInterval(() => {
      for (const client of wss.clients) {
        if (client.isAlive === false) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }, 25000);

    wss.on('close', () => clearInterval(heartbeat));
  }

  getOrCreateRoom(room) {
    if (!this.rooms.has(room)) {
      this.rooms.set(room, new Map());
    }
    return this.rooms.get(room);
  }

  allocatePlayerSlot(roomMap) {
    const used = new Set();
    for (const peer of roomMap.values()) {
      if (peer.playerSlot != null) used.add(peer.playerSlot);
    }
    for (let slot = 1; slot <= MAX_PLAYERS; slot++) {
      if (!used.has(slot)) return slot;
    }
    return null;
  }

  removePeer(room, peerId) {
    const roomMap = this.rooms.get(room);
    if (!roomMap) return;
    if (!roomMap.delete(peerId)) return;

    this.broadcast(room, peerId, {
      type: 'peer-left',
      peerId,
    });

    if (roomMap.size === 0) {
      this.rooms.delete(room);
    }
  }

  broadcast(room, excludePeerId, payload) {
    const roomMap = this.rooms.get(room);
    if (!roomMap) return;
    for (const [id, peer] of roomMap.entries()) {
      if (id === excludePeerId) continue;
      this.send(peer.ws, payload);
    }
  }

  send(ws, payload) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  serializePeer(peer) {
    return {
      peerId: peer.peerId,
      role: peer.role,
      name: peer.name,
      playerSlot: peer.playerSlot,
    };
  }

  getRoomSummary() {
    const summary = {};
    for (const [room, peers] of this.rooms.entries()) {
      summary[room] = Array.from(peers.values()).map((p) => this.serializePeer(p));
    }
    return summary;
  }
}
