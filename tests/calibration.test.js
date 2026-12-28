import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyHomography,
  buildScreenCalibration,
  createBackCamTiltPreset,
  createBottomCenterTvPreset,
  getProjectedScreenQuad,
} from '../public/shared/screen-calibration.js';

test('createBackCamTiltPreset adapts keystone smoothly for tilted wide-angle back camera', () => {
  const flat = createBackCamTiltPreset(0, true);
  const tilted = createBackCamTiltPreset(35, true);
  assert.equal(flat.ok, true);
  assert.equal(tilted.ok, true);
  assert.ok(tilted.calibration.points.tl.x > flat.calibration.points.tl.x, 'Tilting upward should narrow top keystone');
  assert.ok(tilted.calibration.rmsError < 0.03);
});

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
