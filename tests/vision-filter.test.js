import assert from 'node:assert/strict';
import test from 'node:test';
import { VisionHandFilter, extractCompactHandJoints } from '../public/shared/vision-filter.js';

function makeHandLandmarks({ cx = 0.5, cy = 0.5, pinched = false, fist = false } = {}) {
  const lm = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  // Wrist below palm center
  lm[0] = { x: cx, y: cy + 0.14, z: 0 };
  lm[2] = { x: cx - 0.06, y: cy + 0.07, z: 0 };
  lm[5] = { x: cx - 0.04, y: cy + 0.01, z: 0 };
  lm[9] = { x: cx, y: cy, z: 0 };
  lm[13] = { x: cx + 0.04, y: cy + 0.01, z: 0 };
  lm[17] = { x: cx + 0.07, y: cy + 0.03, z: 0 };

  if (fist) {
    lm[4] = { x: cx - 0.02, y: cy + 0.03, z: 0 };
    lm[8] = { x: cx - 0.02, y: cy + 0.03, z: 0 };
    lm[12] = { x: cx, y: cy + 0.03, z: 0 };
    lm[16] = { x: cx + 0.02, y: cy + 0.03, z: 0 };
    lm[20] = { x: cx + 0.04, y: cy + 0.04, z: 0 };
  } else if (pinched) {
    lm[4] = { x: cx - 0.03, y: cy - 0.05, z: 0 };
    lm[8] = { x: cx - 0.03, y: cy - 0.05, z: 0 };
    lm[12] = { x: cx, y: cy - 0.15, z: 0 };
    lm[16] = { x: cx + 0.04, y: cy - 0.14, z: 0 };
    lm[20] = { x: cx + 0.08, y: cy - 0.11, z: 0 };
  } else {
    lm[4] = { x: cx - 0.12, y: cy + 0.01, z: 0 };
    lm[8] = { x: cx - 0.05, y: cy - 0.15, z: 0 };
    lm[12] = { x: cx, y: cy - 0.17, z: 0 };
    lm[16] = { x: cx + 0.05, y: cy - 0.15, z: 0 };
    lm[20] = { x: cx + 0.09, y: cy - 0.11, z: 0 };
  }
  return lm;
}

test('VisionHandFilter distinguishes open hand, pinch gather, and closed fist', () => {
  const filter = new VisionHandFilter({ mirrorX: true, useBottomCenterPreset: true });

  const openRes = filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.44 }), 100);
  assert.equal(openRes.state, 'open');
  assert.equal(openRes.joints.length, 22);

  const pinchRes = filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.44, pinched: true }), 133);
  assert.equal(pinchRes.state, 'gather');
  assert.equal(pinchRes.pinchEdge, true);

  const fistRes = filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.44, fist: true }), 166);
  assert.equal(fistRes.state, 'gather');
});

test('VisionHandFilter detects rapid upward flick when open', () => {
  const filter = new VisionHandFilter({ mirrorX: true, useBottomCenterPreset: false });
  filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.72 }), 1000);
  const res = filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.30 }), 1060);
  assert.equal(res.state, 'open');
  assert.equal(res.flickUp, true);
});

test('extractCompactHandJoints outputs 22 finite normalized numbers', () => {
  const joints = extractCompactHandJoints(makeHandLandmarks(), true);
  assert.equal(joints.length, 22);
  assert.ok(joints.every((n) => Number.isFinite(n)));
});
