/**
 * Lightweight, zero-allocation 3D Stardust Floor & Dumbledore Fluid Drag Physics
 * with Wizardmore-inspired multi-layer ethereal stardust & floating bokeh mist motes.
 *
 * Layers (rendered in a single WebGL draw call via `layer` attribute):
 * - Layer 0 (~82%): Dense 3D floor stardust (ice-cyan, cerulean, silvery-white, deep sapphire)
 * - Layer 1 (~12%): Soft floating bokeh / mist motes drifting weightlessly in 3D depth
 * - Layer 2 (~6%) : Distant upper-sky crisp starlight pinpoints for atmospheric depth
 */

export const FLOOR_HALF_WIDTH = 13.5;
export const FLOOR_Z_NEAR = 6.4;
export const FLOOR_Z_FAR = -10.5;
export const FLOOR_BASE_Y = -1.75;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Maps normalized screen hand coords (nx, ny, nz) in [0, 1] into 3D scene space
 * right above the stardust floor.
 */
export function mapNormalizedHandTo3D(nx, ny, nz = 0.5) {
  const x = (clamp(nx, 0, 1) - 0.5) * 19.2;
  const y = 3.2 - clamp(ny, 0, 1) * 4.55;
  const z = -4.2 + clamp(ny, 0, 1) * 6.8 + (clamp(nz, 0, 1) - 0.5) * 2.2;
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
    this.layer = new Float32Array(count); // 0 = floor stardust, 1 = soft bokeh mist mote, 2 = distant canopy pinpoint

    this.resetParticles();
  }

  resetParticles() {
    const count = this.count;
    const zSpan = FLOOR_Z_NEAR - FLOOR_Z_FAR;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const roleRoll = Math.random();

      let x;
      let y;
      let z;
      let layerVal = 0;

      if (roleRoll < 0.82) {
        // Layer 0: Dense 3D stardust floor filling the entire TV perspective
        layerVal = 0;
        const u = Math.random();
        const v = Math.random();
        z = FLOOR_Z_FAR + v * zSpan;
        const depthScale = 1.0 + ((FLOOR_Z_NEAR - z) / zSpan) * 0.45;
        x = (u - 0.5) * 2 * FLOOR_HALF_WIDTH * depthScale;
        y =
          FLOOR_BASE_Y +
          Math.sin(x * 0.38) * Math.cos(z * 0.42) * 0.16 +
          (Math.random() - 0.5) * 0.28;
      } else if (roleRoll < 0.94) {
        // Layer 1: Larger soft floating bokeh / mist motes drifting in 3D space above the floor
        layerVal = 1;
        z = FLOOR_Z_FAR * 0.85 + Math.random() * (zSpan * 0.92);
        const depthScale = 1.0 + ((FLOOR_Z_NEAR - z) / zSpan) * 0.4;
        x = (Math.random() - 0.5) * 2 * FLOOR_HALF_WIDTH * depthScale;
        y = FLOOR_BASE_Y + 0.35 + Math.random() * 4.4;
      } else {
        // Layer 2: Distant upper canopy pinpoints / stars for atmospheric depth
        layerVal = 2;
        z = FLOOR_Z_FAR - 1.0 + Math.random() * 6.0;
        x = (Math.random() - 0.5) * 34.0;
        y = 1.2 + Math.random() * 5.2;
      }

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

      // Distant upper canopy pinpoints shimmer peacefully in place
      if (lyr > 1.5) {
        continue;
      }

      let px = pos[i3];
      let py = pos[i3 + 1];
      let pz = pos[i3 + 2];

      let vx = vel[i3];
      let vy = vel[i3 + 1];
      let vz = vel[i3 + 2];
      let en = energy[i];

      const s = seed[i];
      const hx0 = home[i3] + (lyr > 0.5 ? Math.sin(t * 0.45 + s) * 0.65 : 0);
      const hy0 =
        home[i3 + 1] +
        (lyr > 0.5
          ? Math.cos(t * 0.55 + s * 1.3) * 0.42
          : Math.sin(t * 1.1 + s + home[i3] * 0.32) * 0.08);
      const hz0 = home[i3 + 2] + (lyr > 0.5 ? Math.cos(t * 0.35 + s) * 0.45 : 0);

      // Gentle elastic return toward home (softer for floating mist motes & energized ribbons)
      const baseReturn = lyr > 0.5 ? 0.55 : 1.35;
      const returnK = Math.max(0.25, baseReturn - en * 0.8);
      vx += (hx0 - px) * returnK * safeDt;
      vy += (hy0 - py) * (returnK * 1.1) * safeDt;
      vz += (hz0 - pz) * returnK * safeDt;

      // Apply Dumbledore fluid-drag & orb-gather forces from each tracked hand
      for (let h = 0; h < numHands; h++) {
        const hand = hands3D[h];
        const dx = hand.x - px;
        const dy = hand.y - py;
        const dz = hand.z - pz;
        const distSq = dx * dx + dy * dy + dz * dz;

        if (hand.state === 'gather') {
          // PINCH / FIST: Gather stardust & mist into a levitating, swirling 3D orb
          const gatherR = 5.6;
          if (distSq < gatherR * gatherR) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1 - dist / gatherR;
            const orbRadius = 0.8 + (s % 0.5);
            const radialErr = dist - orbRadius;

            const pull = radialErr * (5.2 * falloff) * safeDt;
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
          // OPEN HAND: Dumbledore fluid ribbon dragging + Wizardmore sparkling wake
          const dragR = 4.0;
          if (distSq < dragR * dragR) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1 - dist / dragR;
            const falloffSq = falloff * falloff;
            const handSpeed = Math.hypot(hand.vx, hand.vy, hand.vz || 0);

            // 1) Cohesive advection along hand sweep trajectory
            const advect = (6.0 + handSpeed * 1.2) * falloffSq * safeDt;
            vx += hand.vx * advect;
            vy += hand.vy * advect;
            vz += (hand.vz || 0) * advect * 0.7;

            // 2) Graceful upward fluid lift & soft dispersion
            const lift = (1.5 + Math.min(4.8, handSpeed * 1.35)) * falloffSq * safeDt;
            vy += lift;

            // Slight inward tether so ribbons stay cohesive & dreamy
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

      if (py < FLOOR_BASE_Y - 0.35) {
        py = FLOOR_BASE_Y - 0.35;
        if (vy < 0) vy *= -0.28;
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
