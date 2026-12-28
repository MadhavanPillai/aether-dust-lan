import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FLOOR_BASE_Y,
  StardustPhysics,
  mapNormalizedHandTo3D,
} from '../public/tv/engine/physics.js';

test('StardustPhysics initializes a grounded 2D fabric grid on the 3D floor', () => {
  const sim = new StardustPhysics(4000);
  assert.ok(sim.cols >= 40 && sim.rows >= 20);
  assert.equal(sim.count, sim.cols * sim.rows);
  assert.equal(sim.pos.length, sim.count * 3);

  let minX = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < sim.count; i++) {
    const x = sim.pos[i * 3];
    const y = sim.pos[i * 3 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  assert.ok(minX < -10 && maxX > 10, 'Floor fabric should span wide across TV perspective');
  assert.ok(maxY < FLOOR_BASE_Y + 0.45, 'All resting particles should stay grounded on the 3D floor');
});

test('StardustPhysics supports dynamic density resizing up to 60k particles', () => {
  const sim = new StardustPhysics(12000);
  const smallCount = sim.count;
  sim.resize(60000);
  assert.ok(sim.count > smallCount * 3);
  assert.equal(sim.pos.length, sim.count * 3);
});

test('Open hand sweep drags fabric smoothly via inter-particle attraction', () => {
  const sim = new StardustPhysics(3000);
  const hand = {
    id: 'hand-0',
    x: 0,
    y: FLOOR_BASE_Y + 0.5,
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

  assert.ok(telemetry.stirredEnergy > 0.05, 'Dragging should energize fabric');
  assert.ok(telemetry.dragSpeed > 1.0, 'Drag speed should be reported for jingling audio');
  assert.equal(telemetry.isGathering, false);
  assert.equal(sim.getSeparatedCount(), 0, 'Open hand sweep should keep fabric intact');
});

test('Every held hand separates its own piece of fabric and self-heals on release', () => {
  const sim = new StardustPhysics(3000);
  const handA = {
    id: 'hand-A',
    x: -4.0,
    y: FLOOR_BASE_Y + 0.4,
    z: 0,
    vx: 0,
    vy: 2.0,
    vz: 0,
    state: 'gather',
  };
  const handB = {
    id: 'hand-B',
    x: 4.0,
    y: FLOOR_BASE_Y + 0.4,
    z: 0,
    vx: 0,
    vy: 2.0,
    vz: 0,
    state: 'gather',
  };

  let telemetry;
  for (let i = 0; i < 15; i++) {
    handA.y += 0.1;
    handB.y += 0.1;
    telemetry = sim.step(1 / 60, [handA, handB]);
  }

  assert.equal(telemetry.isGathering, true);
  assert.ok(sim.getSeparatedCount() > 80, 'Both held hands should separate fabric pieces');

  // Verify two distinct owner slots exist and boundary bonds were torn
  const owners = new Set();
  let tornBonds = 0;
  for (let i = 0; i < sim.count; i++) {
    if (sim.heldBy[i] > 0) owners.add(sim.heldBy[i]);
    if (sim.bondH[i] === 0 || sim.bondV[i] === 0) tornBonds++;
  }
  assert.equal(owners.size, 2, 'Each held hand must separate its own piece of fabric');
  assert.ok(tornBonds > 10, 'Boundary seams around held pieces must tear cleanly');

  // Release both hands -> separated count drops to 0 and bonds self-heal
  sim.step(1 / 60, []);
  assert.equal(sim.getSeparatedCount(), 0, 'Releasing hands releases separated pieces');
});

test('mapNormalizedHandTo3D maps screen corners cleanly into 3D scene bounds', () => {
  const leftTop = mapNormalizedHandTo3D(0, 0, 0.5);
  const rightBottom = mapNormalizedHandTo3D(1, 1, 0.5);
  assert.ok(leftTop.x < 0 && rightBottom.x > 0);
  assert.ok(leftTop.y > rightBottom.y);
});
