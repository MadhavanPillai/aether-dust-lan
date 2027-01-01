import {
  HAND_CHANNEL_NAME,
  HAND_CHANNEL_OPTIONS,
  EVENTS_CHANNEL_NAME,
  EVENTS_CHANNEL_OPTIONS,
  buildWsUrl,
  shouldConnectRoles,
} from './protocol.js';

const MAX_UDP_BUFFER_BYTES = 4096;

/**
 * Local-LAN WebRTC mesh client.
 * - Uses Signaling WebSocket only for room discovery and SDP/ICE exchange.
 * - Runs pure LAN ICE (`iceServers: []`) with zero external cloud dependencies.
 * - Opens two dedicated RTCDataChannels per peer:
 *   1) `hand`   : unordered, maxRetransmits=0 (UDP-like fire-and-forget) for 60Hz hand motion
 *   2) `events` : ordered, reliable for calibration, Patronus toggle/cast, and settings sync
 */
export class RtcRoomClient {
  constructor({
    role,
    room,
    name = '',
    iceServers = [],
    onStatus = () => {},
    onPeersChange = () => {},
    onHand = () => {},
    onUdpPong = () => {},
    onEvent = () => {},
  }) {
    this.role = role;
    this.room = room;
    this.name = name;
    this.iceServers = iceServers;

    this.onStatus = onStatus;
    this.onPeersChange = onPeersChange;
    this.onHand = onHand;
    this.onUdpPong = onUdpPong;
    this.onEvent = onEvent;

    this.ws = null;
    this.self = null;
    /** @type {Map<string, any>} */
    this.peers = new Map();
    this.closed = false;
    this.reconnectTimer = null;
    this.pingTimer = null;
  }

  connect() {
    this.closed = false;
    this.openSocket();
    if (!this.pingTimer) {
      this.pingTimer = setInterval(() => this.pingConnectedPeers(), 2500);
    }
  }

  disconnect() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId);
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  openSocket() {
    if (this.closed) return;
    this.onStatus({ ws: 'connecting', room: this.room });
    const ws = new WebSocket(buildWsUrl());
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.onStatus({ ws: 'connected', room: this.room });
      ws.send(
        JSON.stringify({
          type: 'join',
          room: this.room,
          role: this.role,
          name: this.name,
        }),
      );
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      this.handleSignalingMessage(msg);
    });

    ws.addEventListener('close', () => {
      this.onStatus({ ws: 'disconnected', room: this.room });
      if (!this.closed) {
        this.reconnectTimer = setTimeout(() => this.openSocket(), 1800);
      }
    });

    ws.addEventListener('error', () => {
      this.onStatus({ ws: 'error', room: this.room });
    });
  }

  sendSignal(to, data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'signal', to, data }));
    }
  }

  async handleSignalingMessage(msg) {
    if (msg.type === 'welcome') {
      this.self = {
        peerId: msg.peerId,
        role: msg.role,
        name: msg.name,
        room: msg.room,
        playerSlot: msg.playerSlot,
      };
      this.onStatus({ ws: 'joined', self: this.self, room: msg.room });

      for (const peerInfo of msg.peers || []) {
        if (shouldConnectRoles(this.role, peerInfo.role)) {
          await this.createPeerConnection(peerInfo, true);
        }
      }
      this.emitPeers();
      return;
    }

    if (msg.type === 'peer-joined') {
      const peerInfo = msg.peer;
      if (peerInfo && shouldConnectRoles(this.role, peerInfo.role)) {
        await this.createPeerConnection(peerInfo, false);
        this.emitPeers();
      }
      return;
    }

    if (msg.type === 'peer-left') {
      this.closePeer(msg.peerId);
      this.emitPeers();
      return;
    }

    if (msg.type === 'signal') {
      await this.handleRtcSignal(msg.from, msg.data);
    }
  }

  async createPeerConnection(peerInfo, isInitiator) {
    if (this.peers.has(peerInfo.peerId)) {
      return this.peers.get(peerInfo.peerId);
    }

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
    });

    const entry = {
      ...peerInfo,
      pc,
      handChannel: null,
      eventsChannel: null,
      pendingCandidates: [],
      remoteDescSet: false,
      iceState: pc.iceConnectionState,
      rttMs: null,
    };
    this.peers.set(peerInfo.peerId, entry);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignal(peerInfo.peerId, {
          kind: 'ice',
          candidate: event.candidate,
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      entry.iceState = pc.iceConnectionState;
      this.emitPeers();
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        this.closePeer(peerInfo.peerId);
        this.emitPeers();
      }
    };

    pc.ondatachannel = (event) => {
      this.attachDataChannel(entry, event.channel);
    };

    if (isInitiator) {
      const handChannel = pc.createDataChannel(HAND_CHANNEL_NAME, HAND_CHANNEL_OPTIONS);
      const eventsChannel = pc.createDataChannel(EVENTS_CHANNEL_NAME, EVENTS_CHANNEL_OPTIONS);
      this.attachDataChannel(entry, handChannel);
      this.attachDataChannel(entry, eventsChannel);

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.sendSignal(peerInfo.peerId, {
          kind: 'sdp',
          description: pc.localDescription,
          meta: this.self,
        });
      } catch (err) {
        console.error('Failed to create WebRTC offer:', err);
      }
    }

    return entry;
  }

  attachDataChannel(entry, channel) {
    if (channel.label === HAND_CHANNEL_NAME) {
      entry.handChannel = channel;
    } else if (channel.label === EVENTS_CHANNEL_NAME) {
      entry.eventsChannel = channel;
    }

    channel.onopen = () => {
      this.emitPeers();
      if (channel.label === EVENTS_CHANNEL_NAME) {
        this.sendPing(entry);
      }
    };

    channel.onclose = () => {
      this.emitPeers();
    };

    channel.onmessage = (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (channel.label === HAND_CHANNEL_NAME) {
        if (data.type === 'ping' && typeof data.t0 === 'number') {
          this.sendToChannel(entry.handChannel, { type: 'pong', t0: data.t0 }, false);
          return;
        }
        if (data.type === 'pong' && typeof data.t0 === 'number') {
          const recvNow = performance.now();
          entry.rttMs = Math.max(1, Math.round(recvNow - data.t0));
          this.onUdpPong(entry, data.t0, recvNow);
          return;
        }
        this.onHand(entry, data);
        return;
      }

      if (data.type === 'ping') {
        this.sendToChannel(entry.eventsChannel, { type: 'pong', ts: data.ts });
        return;
      }

      if (data.type === 'pong' && typeof data.ts === 'number') {
        entry.rttMs = Math.max(1, Math.round(performance.now() - data.ts));
        this.emitPeers();
        return;
      }

      this.onEvent(entry, data);
    };
  }

  async handleRtcSignal(fromPeerId, data) {
    let entry = this.peers.get(fromPeerId);
    if (!entry) {
      const meta = data.meta || { peerId: fromPeerId, role: 'phone', name: fromPeerId, playerSlot: 1 };
      entry = await this.createPeerConnection(meta, false);
    }

    const { pc } = entry;

    if (data.kind === 'sdp' && data.description) {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(data.description));
        entry.remoteDescSet = true;

        for (const candidate of entry.pendingCandidates) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
        }
        entry.pendingCandidates = [];

        if (data.description.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.sendSignal(fromPeerId, {
            kind: 'sdp',
            description: pc.localDescription,
            meta: this.self,
          });
        }
      } catch (err) {
        console.error('Failed handling SDP signal:', err);
      }
      return;
    }

    if (data.kind === 'ice' && data.candidate) {
      if (entry.remoteDescSet) {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
      } else {
        entry.pendingCandidates.push(data.candidate);
      }
    }
  }

  closePeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    try {
      entry.handChannel?.close();
      entry.eventsChannel?.close();
      entry.pc?.close();
    } catch {
      // Ignore close errors
    }
    this.peers.delete(peerId);
  }

  sendToChannel(channel, payload, dropIfBackpressured = false) {
    if (!channel || channel.readyState !== 'open') return false;
    if (dropIfBackpressured && channel.bufferedAmount > MAX_UDP_BUFFER_BYTES) {
      return false;
    }
    try {
      channel.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Sends high-frequency hand coordinates over the unordered UDP-like channel.
   * Drops stale frames if the send buffer has backpressure.
   */
  sendHand(payload, targetRole = 'tv') {
    let sent = 0;
    for (const entry of this.peers.values()) {
      if (targetRole && entry.role !== targetRole) continue;
      if (this.sendToChannel(entry.handChannel, payload, true)) {
        sent += 1;
      }
    }
    return sent;
  }

  /**
   * Sends reliable control/state events over the ordered events channel.
   */
  sendEvent(payload, targetRole = null) {
    let sent = 0;
    for (const entry of this.peers.values()) {
      if (targetRole && entry.role !== targetRole) continue;
      if (this.sendToChannel(entry.eventsChannel, payload, false)) {
        sent += 1;
      }
    }
    return sent;
  }

  pingConnectedPeers() {
    for (const entry of this.peers.values()) {
      this.sendPing(entry);
    }
  }

  sendPing(entry) {
    if (entry.eventsChannel?.readyState === 'open') {
      this.sendToChannel(entry.eventsChannel, { type: 'ping', ts: performance.now() });
    }
  }

  /**
   * Sends a lightweight clock-sync ping over the unordered `hand` DataChannel
   * to measure true 1-way WebRTC UDP transit lag.
   */
  sendHandPing(targetRole = null) {
    let sent = 0;
    const t0 = performance.now();
    for (const entry of this.peers.values()) {
      if (targetRole && entry.role !== targetRole) continue;
      if (entry.handChannel?.readyState === 'open') {
        if (this.sendToChannel(entry.handChannel, { type: 'ping', t0 }, false)) {
          sent += 1;
        }
      }
    }
    return sent;
  }

  getConnectedSummary() {
    return Array.from(this.peers.values()).map((p) => ({
      peerId: p.peerId,
      role: p.role,
      name: p.name,
      playerSlot: p.playerSlot,
      iceState: p.iceState,
      handOpen: p.handChannel?.readyState === 'open',
      eventsOpen: p.eventsChannel?.readyState === 'open',
      rttMs: p.rttMs,
    }));
  }

  emitPeers() {
    this.onPeersChange(this.getConnectedSummary());
  }
}
