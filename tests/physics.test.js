import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FLOOR_BASE_Y,
  StardustPhysics,
  mapNormalizedHandTo3D,
} from '../public/tv/engine/physics.js';

test('StardustPhysics initializes all stardust and low-lying mist grounded on the 3D floor', () => {
  const sim = new StardustPhysics(4000);
  assert.equal(sim.count, 4000);
  assert.equal(sim.pos.length, 4000 * 3);
  assert.equal(sim.layer.length, 4000);

  let floorCount = 0;
  let mistCount = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < sim.count; i++) {
    const x = sim.pos[i * 3];
    const y = sim.pos[i * 3 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (sim.layer[i] === 0) floorCount++;
    else mistCount++;
  }
  assert.ok(minX < -10 && maxX > 10, 'Floor should span wide across TV perspective');
  assert.ok(maxY < FLOOR_BASE_Y + 0.45, 'All resting particles should stay grounded on the 3D floor');
  assert.ok(floorCount > 3000, 'Majority of particles should be fine floor stardust');
  assert.ok(mistCount > 250, 'Should include low-lying floor bokeh mist motes');
});

test('StardustPhysics supports dynamic density resizing up to 60k particles', () => {
  const sim = new StardustPhysics(12000);
  assert.equal(sim.count, 12000);
  sim.resize(60000);
  assert.equal(sim.count, 60000);
  assert.equal(sim.pos.length, 60000 * 3);
});

test('Open hand sweep drags nearby particles along hand velocity (Dumbledore fluid drag)', () => {
  const sim = new StardustPhysics(3000);
  const hand = {
    x: 0,
    y: FLOOR_BASE_Y + 0.6,
    z: 0,
    vx: 12.0,
    vy: 3.5,
    vz: 0,
    state: 'open',
  };

  let telemetry;
  for (let i = 0; i < 12; i++) {
    telemetry = sim.step(1 / 60, [hand]);
  }

  assert.ok(telemetry.stirredEnergy > 0.05, 'Dragging should energize nearby stardust');
  assert.ok(telemetry.dragSpeed > 1.0, 'Drag speed should be reported for jingling audio');
  assert.equal(telemetry.isGathering, false);
});

test('Gather state pulls particles into an orb and reports isGathering=true', () => {
  const sim = new StardustPhysics(3000);
  const hand = {
    x: 0,
    y: FLOOR_BASE_Y + 1.4,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    state: 'gather',
  };

  let telemetry;
  for (let i = 0; i < 20; i++) {
    telemetry = sim.step(1 / 60, [hand]);
  }

  assert.equal(telemetry.isGathering, true);
  assert.ok(telemetry.stirredEnergy > 0.05, 'Gathering should energize stardust orb');
});

test('mapNormalizedHandTo3D maps screen corners cleanly into 3D scene bounds', () => {
  const leftTop = mapNormalizedHandTo3D(0, 0, 0.5);
  const rightBottom = mapNormalizedHandTo3D(1, 1, 0.5);
  assert.ok(leftTop.x < 0 && rightBottom.x > 0);
  assert.ok(leftTop.y > rightBottom.y);
});
