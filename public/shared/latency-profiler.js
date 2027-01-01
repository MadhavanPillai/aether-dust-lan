/**
 * Lightweight, zero-allocation-hot-path real-time latency profiler for Aether Dust LAN.
 * Measures:
 * - Mobile Sender: MediaPipe inference (avg/p95), post-processing overhead (avg/p95), capture FPS, seq.
 * - WebRTC Unordered DataChannel: 1-way transit latency (avg/max) via ping/pong + dropped seq gaps.
 * - TV Receiver: Recv-to-Render wait (ms), WebGL render CPU time (ms), TV FPS, and estimated end-to-end total.
 */

export class RollingWindow {
  constructor(size = 60) {
    this.size = Math.max(2, size);
    this.buf = new Float64Array(this.size);
    this.scratch = new Float64Array(this.size);
    this.idx = 0;
    this.filled = 0;
    this.sum = 0;
    this.lastValue = 0;
    this.allTimeMax = 0;
  }

  push(val) {
    if (!Number.isFinite(val)) return;
    if (this.filled === this.size) {
      this.sum -= this.buf[this.idx];
    } else {
      this.filled += 1;
    }
    this.buf[this.idx] = val;
    this.sum += val;
    this.lastValue = val;
    if (val > this.allTimeMax) this.allTimeMax = val;
    this.idx = (this.idx + 1) % this.size;
  }

  count() {
    return this.filled;
  }

  latest() {
    return this.filled > 0 ? this.lastValue : 0;
  }

  avg() {
    return this.filled > 0 ? this.sum / this.filled : 0;
  }

  max() {
    if (this.filled === 0) return 0;
    let m = -Infinity;
    for (let i = 0; i < this.filled; i++) {
      if (this.buf[i] > m) m = this.buf[i];
    }
    return m;
  }

  p95() {
    if (this.filled === 0) return 0;
    const n = this.filled;
    for (let i = 0; i < n; i++) {
      this.scratch[i] = this.buf[i];
    }
    const slice = this.scratch.subarray(0, n);
    slice.sort();
    const rank = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
    return slice[rank];
  }

  reset() {
    this.idx = 0;
    this.filled = 0;
    this.sum = 0;
    this.lastValue = 0;
    this.allTimeMax = 0;
  }
}

function round1(n) {
  return Math.round((Number.isFinite(n) ? n : 0) * 10) / 10;
}

export class MobileLatencyProfiler {
  constructor(windowSize = 60) {
    this.inferWindow = new RollingWindow(windowSize);
    this.postWindow = new RollingWindow(windowSize);
    this.frameIntervalWindow = new RollingWindow(windowSize);
    this.lastFrameTs = null;
    this.seq = 0;
    this.resolution = '0x0';
  }

  /**
   * Records a processed camera frame right before DataChannel send.
   * Returns compact telemetry fields to attach to the outgoing packet.
   */
  recordFrame({ tFrame, tInferDone, tSend, width = 0, height = 0 }) {
    const inferMs = Math.max(0, tInferDone - tFrame);
    const postMs = Math.max(0, tSend - tInferDone);

    this.inferWindow.push(inferMs);
    this.postWindow.push(postMs);

    if (this.lastFrameTs !== null) {
      const dt = tFrame - this.lastFrameTs;
      if (dt > 0 && dt < 2000) {
        this.frameIntervalWindow.push(dt);
      }
    }
    this.lastFrameTs = tFrame;

    if (width > 0 && height > 0) {
      this.resolution = `${width}x${height}`;
    }

    this.seq += 1;
    const fps = this.getCaptureFps();

    return {
      seq: this.seq,
      tSend: round1(tSend),
      inferMs: round1(inferMs),
      postMs: round1(postMs),
      mFps: round1(fps),
      res: this.resolution,
    };
  }

  getCaptureFps() {
    const avgDt = this.frameIntervalWindow.avg();
    return avgDt > 0 ? 1000 / avgDt : 0;
  }

  getSnapshot() {
    return {
      seq: this.seq,
      fps: round1(this.getCaptureFps()),
      inferAvgMs: round1(this.inferWindow.avg()),
      inferP95Ms: round1(this.inferWindow.p95()),
      postAvgMs: round1(this.postWindow.avg()),
      postP95Ms: round1(this.postWindow.p95()),
      resolution: this.resolution,
    };
  }
}

export const CSV_HEADER =
  'timestamp_iso,mobile_fps,res,infer_avg_ms,infer_p95_ms,post_avg_ms,transit_avg_ms,transit_max_ms,dropped_seq,recv_to_render_ms,render_ms,tv_fps,total_est_ms';

export class TvLatencyProfiler {
  constructor(windowSize = 60) {
    this.inferWindow = new RollingWindow(windowSize);
    this.postWindow = new RollingWindow(windowSize);
    this.transitWindow = new RollingWindow(30);
    this.recvToRenderWindow = new RollingWindow(windowSize);
    this.renderWindow = new RollingWindow(windowSize);
    this.tvFrameIntervalWindow = new RollingWindow(windowSize);

    this.lastSeqByPeer = new Map();
    this.droppedSeqCount = 0;
    this.packetsReceived = 0;
    this.mobileFps = 0;
    this.mobileRes = '--';

    this.pendingRecvAt = null;
    this.lastRafTs = null;
    this.transitMaxSpikeMs = 0;
  }

  recordHandPacket(peerId, msg, recvNow = performance.now()) {
    this.packetsReceived += 1;
    this.pendingRecvAt = recvNow;

    if (typeof msg.inferMs === 'number' && Number.isFinite(msg.inferMs)) {
      this.inferWindow.push(Math.max(0, msg.inferMs));
    }
    if (typeof msg.postMs === 'number' && Number.isFinite(msg.postMs)) {
      this.postWindow.push(Math.max(0, msg.postMs));
    }
    if (typeof msg.mFps === 'number' && Number.isFinite(msg.mFps)) {
      this.mobileFps = msg.mFps;
    }
    if (typeof msg.res === 'string' && msg.res) {
      this.mobileRes = msg.res;
    }

    if (typeof msg.seq === 'number' && Number.isFinite(msg.seq)) {
      const key = String(peerId || 'default');
      const prev = this.lastSeqByPeer.get(key);
      if (prev !== undefined) {
        if (msg.seq > prev + 1) {
          this.droppedSeqCount += msg.seq - prev - 1;
        } else if (msg.seq <= 2 && prev > 10) {
          // Sender restarted sequence cleanly
          this.lastSeqByPeer.set(key, msg.seq);
          return;
        }
      }
      if (prev === undefined || msg.seq > prev) {
        this.lastSeqByPeer.set(key, msg.seq);
      }
    }
  }

  recordPong(t0, recvNow = performance.now()) {
    if (typeof t0 !== 'number' || !Number.isFinite(t0)) return 0;
    const oneWayMs = Math.max(0, (recvNow - t0) / 2);
    this.transitWindow.push(oneWayMs);
    if (oneWayMs > this.transitMaxSpikeMs) {
      this.transitMaxSpikeMs = oneWayMs;
    }
    return oneWayMs;
  }

  onFrameStart(rafNow = performance.now()) {
    if (this.lastRafTs !== null) {
      const dt = rafNow - this.lastRafTs;
      if (dt > 0 && dt < 2000) {
        this.tvFrameIntervalWindow.push(dt);
      }
    }
    this.lastRafTs = rafNow;

    if (this.pendingRecvAt !== null) {
      const waitMs = Math.max(0, rafNow - this.pendingRecvAt);
      this.recvToRenderWindow.push(waitMs);
      this.pendingRecvAt = null;
    }
  }

  recordRenderDuration(renderMs) {
    if (Number.isFinite(renderMs) && renderMs >= 0) {
      this.renderWindow.push(renderMs);
    }
  }

  getTvFps() {
    const avgDt = this.tvFrameIntervalWindow.avg();
    return avgDt > 0 ? 1000 / avgDt : 0;
  }

  getSnapshot() {
    const inferAvg = this.inferWindow.avg();
    const inferP95 = this.inferWindow.p95();
    const postAvg = this.postWindow.avg();
    const transitAvg = this.transitWindow.avg();
    const transitMax = Math.max(this.transitWindow.max(), this.transitMaxSpikeMs);
    const recvToRenderAvg = this.recvToRenderWindow.avg();
    const renderAvg = this.renderWindow.avg();
    const totalEst = inferAvg + transitAvg + recvToRenderAvg + renderAvg;

    return {
      mobileFps: round1(this.mobileFps),
      mobileRes: this.mobileRes,
      inferAvgMs: round1(inferAvg),
      inferP95Ms: round1(inferP95),
      postAvgMs: round1(postAvg),
      transitAvgMs: round1(transitAvg),
      transitMaxMs: round1(transitMax),
      droppedSeq: this.droppedSeqCount,
      recvToRenderMs: round1(recvToRenderAvg),
      renderMs: round1(renderAvg),
      tvFps: round1(this.getTvFps()),
      totalEstMs: round1(totalEst),
      packetsReceived: this.packetsReceived,
    };
  }

  formatCsvRow(isoTimestamp = new Date().toISOString()) {
    const s = this.getSnapshot();
    return [
      isoTimestamp,
      s.mobileFps.toFixed(1),
      s.mobileRes,
      s.inferAvgMs.toFixed(1),
      s.inferP95Ms.toFixed(1),
      s.postAvgMs.toFixed(1),
      s.transitAvgMs.toFixed(1),
      s.transitMaxMs.toFixed(1),
      s.droppedSeq,
      s.recvToRenderMs.toFixed(1),
      s.renderMs.toFixed(1),
      s.tvFps.toFixed(1),
      s.totalEstMs.toFixed(1),
    ].join(',');
  }
}
