import assert from 'node:assert/strict';
import test from 'node:test';
import { VisionHandFilter, extractCompactHandJoints } from '../public/shared/vision-filter.js';

function makeHandLandmarks({ cx = 0.5, cy = 0.5, scale = 1.0, pinched = false, fist = false } = {}) {
  const lm = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  const s = scale;
  lm[0] = { x: cx, y: cy + 0.14 * s, z: 0 };
  lm[2] = { x: cx - 0.06 * s, y: cy + 0.07 * s, z: 0 };
  lm[5] = { x: cx - 0.04 * s, y: cy + 0.01 * s, z: 0 };
  lm[9] = { x: cx, y: cy, z: 0 };
  lm[13] = { x: cx + 0.04 * s, y: cy + 0.01 * s, z: 0 };
  lm[17] = { x: cx + 0.07 * s, y: cy + 0.03 * s, z: 0 };

  if (fist) {
    lm[4] = { x: cx - 0.02 * s, y: cy + 0.03 * s, z: 0 };
    lm[8] = { x: cx - 0.02 * s, y: cy + 0.03 * s, z: 0 };
    lm[12] = { x: cx, y: cy + 0.03 * s, z: 0 };
    lm[16] = { x: cx + 0.02 * s, y: cy + 0.03 * s, z: 0 };
    lm[20] = { x: cx + 0.04 * s, y: cy + 0.04 * s, z: 0 };
  } else if (pinched) {
    lm[4] = { x: cx - 0.03 * s, y: cy - 0.05 * s, z: 0 };
    lm[8] = { x: cx - 0.03 * s, y: cy - 0.05 * s, z: 0 };
    lm[12] = { x: cx, y: cy - 0.15 * s, z: 0 };
    lm[16] = { x: cx + 0.04 * s, y: cy - 0.14 * s, z: 0 };
    lm[20] = { x: cx + 0.08 * s, y: cy - 0.11 * s, z: 0 };
  } else {
    lm[4] = { x: cx - 0.12 * s, y: cy + 0.01 * s, z: 0 };
    lm[8] = { x: cx - 0.05 * s, y: cy - 0.15 * s, z: 0 };
    lm[12] = { x: cx, y: cy - 0.17 * s, z: 0 };
    lm[16] = { x: cx + 0.05 * s, y: cy - 0.15 * s, z: 0 };
    lm[20] = { x: cx + 0.09 * s, y: cy - 0.11 * s, z: 0 };
  }
  return lm;
}

test('VisionHandFilter distinguishes open hand, pinch gather, and closed fist', () => {
  const filter = new VisionHandFilter({ mirrorX: true, useBottomCenterPreset: true });

  const openRes = filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.44 }), 100);
  assert.equal(openRes.state, 'open');
  assert.equal(openRes.joints.length, 22);
  assert.equal(openRes.z, 0.5, 'Z is locked to 0.5 to nullify zoom effects');

  const pinchRes = filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.44, pinched: true }), 133);
  assert.equal(pinchRes.state, 'gather');
  assert.equal(pinchRes.pinchEdge, true);

  const fistRes = filter.update(makeHandLandmarks({ cx: 0.5, cy: 0.44, fist: true }), 166);
  assert.equal(fistRes.state, 'gather');
});

test('Distance normalization nullifies zoom effects when hand is closer vs farther', () => {
  const closeFilter = new VisionHandFilter({
    mirrorX: false,
    useBottomCenterPreset: false,
    marginX: 0,
    marginY: 0,
    refPalmSpan: 0.14,
  });
  const farFilter = new VisionHandFilter({
    mirrorX: false,
    useBottomCenterPreset: false,
    marginX: 0,
    marginY: 0,
    refPalmSpan: 0.14,
  });

  // Hand at 2x closer (scale=2) displaced +0.20 in camera X vs hand at 1x (scale=1) displaced +0.10 in camera X
  // Both represent the same physical displacement from center -> normalized X should match!
  const closeRes = closeFilter.update(makeHandLandmarks({ cx: 0.7, cy: 0.5, scale: 2.0 }), 100);
  const farRes = farFilter.update(makeHandLandmarks({ cx: 0.6, cy: 0.5, scale: 1.0 }), 100);

  assert.ok(closeRes.scaleComp < 0.6, 'Close hand should be scaled down to nullify zoom');
  assert.ok(Math.abs(closeRes.x - farRes.x) < 0.03, 'Normalized screen X should stay consistent across camera distance');
});

test('extractCompactHandJoints outputs 22 finite normalized numbers', () => {
  const joints = extractCompactHandJoints(makeHandLandmarks(), true);
  assert.equal(joints.length, 22);
  assert.ok(joints.every((n) => Number.isFinite(n)));
});
