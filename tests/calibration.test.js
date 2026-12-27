import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyHomography,
  buildScreenCalibration,
  createBottomCenterTvPreset,
  getProjectedScreenQuad,
} from '../public/shared/screen-calibration.js';

test('createBottomCenterTvPreset produces valid projective calibration for TV bottom-center', () => {
  const res = createBottomCenterTvPreset('user');
  assert.equal(res.ok, true);
  assert.ok(res.calibration.homography.length === 9);
  assert.ok(res.calibration.rmsError < 0.03);

  const centerMapped = applyHomography(res.calibration.homography, 0.5, 0.44);
  assert.ok(Math.abs(centerMapped.x - 0.5) < 0.03);
  assert.ok(Math.abs(centerMapped.y - 0.5) < 0.03);

  const quad = getProjectedScreenQuad(res.calibration);
  assert.equal(quad.length, 4);
});

test('buildScreenCalibration solves exact 4-corner + center homography', () => {
  const res = buildScreenCalibration({
    tl: { x: 0.2, y: 0.15 },
    tr: { x: 0.8, y: 0.15 },
    br: { x: 0.85, y: 0.8 },
    bl: { x: 0.15, y: 0.8 },
    center: { x: 0.5, y: 0.48 },
  });
  assert.equal(res.ok, true);
  assert.equal(res.calibration.hasCenter, true);
  assert.ok(res.calibration.rmsError < 0.03);
});

test('buildScreenCalibration rejects crossed/concave corners', () => {
  const res = buildScreenCalibration({
    tl: { x: 0.2, y: 0.2 },
    tr: { x: 0.8, y: 0.8 },
    br: { x: 0.8, y: 0.2 },
    bl: { x: 0.2, y: 0.8 },
  });
  assert.equal(res.ok, false);
});
