/**
 * Lightweight, zero-allocation 3D Stardust Floor & Dumbledore Fluid Drag Physics
 * with Wizardmore-inspired ethereal stardust & low-lying floor mist motes.
 *
 * All particles rest cleanly ON the 3D floor plane in the lower half of the TV screen,
 * leaving the dark void above open until your hand sweeps and lifts glowing ribbons
 * or gathers a levitating orb up off the floor.
 */

export const FLOOR_HALF_WIDTH = 15.0;
export const FLOOR_Z_NEAR = 5.6;
export const FLOOR_Z_FAR = -14.0;
export const FLOOR_BASE_Y = -2.0;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Maps normalized screen hand coords (nx, ny, nz) in [0, 1] into 3D scene space
 * spanning from the 3D floor up into the dark air above it.
 */
export function mapNormalizedHandTo3D(nx, ny, nz = 0.5) {
  const x = (clamp(nx, 0, 1) - 0.5) * 19.5;
  // Bottom of TV (ny=1) dips right into the 3D floor; higher on TV (ny=0) lifts dust into the air
  const y = 3.0 - clamp(ny, 0, 1) * 5.0;
  const z = -5.5 + clamp(ny, 0, 1) * 8.2 + (clamp(nz, 0, 1) - 0.5) * 2.0;
  return { x, y, z };
}

export class StardustPhysics {
  constructor(count = 24000) {
    this.count = 0;
    this.time = 0;

    // Per-frame telemetry for procedural jingling audio
    this.lastStirredEnergy = 0;
    this.lastDragSpeed = 0;
    this.lastActivePan = 0;
    this.lastAnyGathering = false;

    this.resize(count);
  }

  resize(newCount) {
    const count = Math.max(2000, Math.min(65000, Math.floor(newCount)));
    this.count = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.home = new Float32Array(count * 3);
    this.seed = new Float32Array(count);
    this.energy = new Float32Array(count);
    this.colorMix = new Float32Array(count); // 0 = deep sapphire, 0.5 = electric cerulean, 1 = ice-cyan/white
    this.layer = new Float32Array(count); // 0 = fine floor stardust, 1 = soft low-lying floor bokeh mist mote

    this.resetParticles();
  }

  resetParticles() {
    const count = this.count;
    const zSpan = FLOOR_Z_NEAR - FLOOR_Z_FAR;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const isFloorMist = Math.random() < 0.12;
      const layerVal = isFloorMist ? 1 : 0;

      // Distribute densely across the 3D perspective floor trapezoid (edge-to-edge on 16:9 TV)
      const u = Math.random();
      // Slight near-floor density bias so the foreground floor feels lush and grounded
      const v = Math.pow(Math.random(), 0.85);
      const z = FLOOR_Z_FAR + v * zSpan;
      const depthScale = 1.0 + ((FLOOR_Z_NEAR - z) / zSpan) * 0.65;
      const x = (u - 0.5) * 2 * FLOOR_HALF_WIDTH * depthScale;

      // Keep ALL particles strictly grounded ON the 3D floor surface
      const ripple = Math.sin(x * 0.36) * Math.cos(z * 0.4) * 0.08;
      const y = isFloorMist
        ? FLOOR_BASE_Y + 0.05 + Math.random() * 0.22 + ripple
        : FLOOR_BASE_Y + (Math.random() - 0.5) * 0.09 + ripple;

      this.home[i3] = x;
      this.home[i3 + 1] = y;
      this.home[i3 + 2] = z;

      this.pos[i3] = x;
      this.pos[i3 + 1] = y;
      this.pos[i3 + 2] = z;

      this.vel[i3] = 0;
      this.vel[i3 + 1] = 0;
      this.vel[i3 + 2] = 0;

      this.seed[i] = Math.random() * Math.PI * 2;
      this.energy[i] = 0;
      this.layer[i] = layerVal;
      this.colorMix[i] = Math.random();
    }
  }

  /**
   * Advances stardust simulation by `dt` seconds.
   *
   * @param {number} dt
   * @param {Array<{ x: number, y: number, z: number, vx: number, vy: number, vz: number, state: 'open'|'gather' }>} hands3D
   */
  step(dt, hands3D = []) {
    const safeDt = clamp(dt, 0.004, 0.045);
    this.time += safeDt;

    const count = this.count;
    const pos = this.pos;
    const vel = this.vel;
    const home = this.home;
    const seed = this.seed;
    const energy = this.energy;
    const layer = this.layer;

    const numHands = hands3D.length;
    const damping = Math.pow(0.068, safeDt); // Silky viscous fluid damping
    const t = this.time;

    let stirredSum = 0;
    let maxHandSpeed = 0;
    let weightedPan = 0;
    let anyGathering = false;

    for (let h = 0; h < numHands; h++) {
      const hand = hands3D[h];
      const sp = Math.hypot(hand.vx, hand.vy, hand.vz || 0);
      if (sp > maxHandSpeed) {
        maxHandSpeed = sp;
        weightedPan = clamp(hand.x / 9.5, -1, 1);
      }
      if (hand.state === 'gather') anyGathering = true;
    }

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const lyr = layer[i];

      let px = pos[i3];
      let py = pos[i3 + 1];
      let pz = pos[i3 + 2];

      let vx = vel[i3];
      let vy = vel[i3 + 1];
      let vz = vel[i3 + 2];
      let en = energy[i];

      const s = seed[i];
      const hx0 = home[i3] + (lyr > 0.5 ? Math.sin(t * 0.5 + s) * 0.28 : 0);
      const hy0 =
        home[i3 + 1] +
        (lyr > 0.5
          ? Math.sin(t * 0.9 + s) * 0.06
          : Math.sin(t * 1.15 + s + home[i3] * 0.32) * 0.035);
      const hz0 = home[i3 + 2] + (lyr > 0.5 ? Math.cos(t * 0.45 + s) * 0.22 : 0);

      // Smooth return back onto the 3D floor once released (slower while actively energized)
      const returnK = Math.max(0.42, 1.55 - en * 0.95);
      vx += (hx0 - px) * returnK * safeDt;
      vy += (hy0 - py) * (returnK * 1.25) * safeDt;
      vz += (hz0 - pz) * returnK * safeDt;

      // Apply Dumbledore fluid-drag & orb-gather forces from each tracked hand
      for (let h = 0; h < numHands; h++) {
        const hand = hands3D[h];
        const dx = hand.x - px;
        const dy = hand.y - py;
        const dz = hand.z - pz;
        const distSq = dx * dx + dy * dy + dz * dz;

        if (hand.state === 'gather') {
          // PINCH / FIST: Lift & gather floor stardust into a levitating, swirling 3D orb
          const gatherR = 6.2;
          if (distSq < gatherR * gatherR) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1 - dist / gatherR;
            const orbRadius = 0.8 + (s % 0.5);
            const radialErr = dist - orbRadius;

            const pull = radialErr * (5.4 * falloff) * safeDt;
            vx += (dx / dist) * pull;
            vy += (dy / dist) * pull;
            vz += (dz / dist) * pull;

            const swirl = 4.8 * falloff * safeDt;
            vx += (-dz / dist) * swirl;
            vz += (dx / dist) * swirl;
            vy += Math.sin(t * 3.5 + s) * 1.2 * falloff * safeDt;

            vx += hand.vx * 0.85 * falloff * safeDt * 6.5;
            vy += hand.vy * 0.85 * falloff * safeDt * 6.5;
            vz += (hand.vz || 0) * 0.65 * falloff * safeDt * 6.5;

            en = Math.min(1, en + falloff * 2.5 * safeDt);
          }
        } else {
          // OPEN HAND: Dumbledore fluid ribbon dragging up off the 3D floor
          const dragR = 4.6;
          if (distSq < dragR * dragR) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1 - dist / dragR;
            const falloffSq = falloff * falloff;
            const handSpeed = Math.hypot(hand.vx, hand.vy, hand.vz || 0);

            // 1) Cohesive advection along hand sweep trajectory
            const advect = (6.2 + handSpeed * 1.25) * falloffSq * safeDt;
            vx += hand.vx * advect;
            vy += hand.vy * advect;
            vz += (hand.vz || 0) * advect * 0.7;

            // 2) Graceful upward fluid lift off the floor when sweeping
            const lift = (1.8 + Math.min(5.2, handSpeed * 1.4)) * falloffSq * safeDt;
            vy += lift;

            // Slight inward tether so ribbons stay lush & cohesive
            const tether = 1.75 * falloff * (1 - falloff) * safeDt;
            vx += (dx / dist) * tether;
            vz += (dz / dist) * tether;

            // 3) Curl-vortex swirl around hand motion
            const curl = (2.3 + handSpeed * 0.72) * falloffSq * safeDt;
            vx += (-dz / dist) * curl;
            vz += (dx / dist) * curl;

            en = Math.min(1, en + falloff * (0.85 + handSpeed * 0.7) * safeDt * 2.4);
          }
        }
      }

      vx *= damping;
      vy *= damping;
      vz *= damping;

      px += vx * safeDt;
      py += vy * safeDt;
      pz += vz * safeDt;

      // Soft floor surface collision so particles settle cleanly on the floor
      if (py < FLOOR_BASE_Y - 0.12) {
        py = FLOOR_BASE_Y - 0.12;
        if (vy < 0) vy *= -0.22;
      }

      en = Math.max(0, en - safeDt * 0.62);
      if (en > 0.08) stirredSum += en;

      pos[i3] = px;
      pos[i3 + 1] = py;
      pos[i3 + 2] = pz;
      vel[i3] = vx;
      vel[i3 + 1] = vy;
      vel[i3 + 2] = vz;
      energy[i] = en;
    }

    this.lastStirredEnergy = clamp(stirredSum / (count * 0.065), 0, 1);
    this.lastDragSpeed = maxHandSpeed * 0.18;
    this.lastActivePan = weightedPan;
    this.lastAnyGathering = anyGathering;

    return {
      stirredEnergy: this.lastStirredEnergy,
      dragSpeed: this.lastDragSpeed,
      panX: this.lastActivePan,
      isGathering: this.lastAnyGathering,
    };
  }
}
