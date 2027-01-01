import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CSV_HEADER,
  MobileLatencyProfiler,
  RollingWindow,
  TvLatencyProfiler,
} from '../public/shared/latency-profiler.js';

test('RollingWindow computes accurate rolling avg, max, and p95', () => {
  const w = new RollingWindow(10);
  for (let i = 1; i <= 10; i++) {
    w.push(i * 10);
  }
  assert.equal(w.count(), 10);
  assert.equal(w.avg(), 55);
  assert.equal(w.max(), 100);
  assert.equal(w.p95(), 100);

  // Pushing more wraps around the ring buffer
  for (let i = 0; i < 10; i++) {
    w.push(20);
  }
  assert.equal(w.avg(), 20);
  assert.equal(w.p95(), 20);
});

test('MobileLatencyProfiler tracks inference, post-processing, FPS, and packet seq', () => {
  const mobile = new MobileLatencyProfiler(60);
  let pkt;
  for (let i = 0; i < 5; i++) {
    const tFrame = 1000 + i * 40; // 25 FPS
    const tInferDone = tFrame + 18 + i; // 18..22 ms
    const tSend = tInferDone + 2; // 2 ms post-processing
    pkt = mobile.recordFrame({ tFrame, tInferDone, tSend, width: 320, height: 240 });
  }

  assert.equal(pkt.seq, 5);
  assert.equal(pkt.res, '320x240');
  assert.equal(pkt.inferMs, 22);
  assert.equal(pkt.postMs, 2);

  const snap = mobile.getSnapshot();
  assert.equal(snap.fps, 25);
  assert.equal(snap.inferAvgMs, 20);
  assert.equal(snap.inferP95Ms, 22);
  assert.equal(snap.postAvgMs, 2);
});

test('TvLatencyProfiler computes 1-way transit, dropped seq, recvToRender, renderMs, totalMs, and CSV row', () => {
  const tv = new TvLatencyProfiler(60);

  // Record 2 UDP pongs: 10ms RTT (5ms 1-way) and 22ms RTT (11ms 1-way)
  assert.equal(tv.recordPong(100, 110), 5);
  assert.equal(tv.recordPong(200, 222), 11);

  // Receive seq 1, then seq 4 (2 dropped packets: seq 2 & 3)
  tv.recordHandPacket('phone-1', { seq: 1, inferMs: 20, postMs: 1.5, mFps: 24.5, res: '320x240' }, 500);
  tv.onFrameStart(506); // 6ms recv->render wait
  tv.recordRenderDuration(4.0);

  tv.recordHandPacket('phone-1', { seq: 4, inferMs: 24, postMs: 2.5, mFps: 24.5, res: '320x240' }, 540);
  tv.onFrameStart(548); // 8ms recv->render wait
  tv.recordRenderDuration(6.0);

  const snap = tv.getSnapshot();
  assert.equal(snap.droppedSeq, 2);
  assert.equal(snap.inferAvgMs, 22);
  assert.equal(snap.transitAvgMs, 8);
  assert.equal(snap.transitMaxMs, 11);
  assert.equal(snap.recvToRenderMs, 7);
  assert.equal(snap.renderMs, 5);
  // totalEstMs = 22 + 8 + 7 + 5 = 42.0
  assert.equal(snap.totalEstMs, 42);

  const row = tv.formatCsvRow('2027-01-01T00:00:00.000Z');
  assert.equal(CSV_HEADER.split(',').length, row.split(',').length);
  assert.ok(row.includes('320x240'));
  assert.ok(row.endsWith(',42.0'));
});
