/**
 * Lightweight, zero-allocation 3D Stardust Floor & Dumbledore Fluid Drag Physics.
 *
 * - Fills the entire TV perspective floor with luminous stardust particles.
 * - Open-hand motion drags particles in fluid, swirling Ministry-of-Magic water-like ribbons.
 * - Pinch / closed fist gathers surrounding particles into a levitating, orbiting 3D orb
 *   that follows your hand and cascades forward on release.
 * - Optional Patronus cast creates an expanding silver-cyan shockwave crest across the floor
 *   (can be switched off anytime via `setPatronusEnabled(false)`).
 */

export const FLOOR_HALF_WIDTH = 13.0;
export const FLOOR_Z_NEAR = 6.2;
export const FLOOR_Z_FAR = -9.8;
export const FLOOR_BASE_Y = -1.75;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Maps normalized screen hand coords (nx, ny, nz) in [0, 1] into 3D scene space
 * right above the stardust floor.
 */
export function mapNormalizedHandTo3D(nx, ny, nz = 0.5) {
  const x = (clamp(nx, 0, 1) - 0.5) * 19.0;
  // Higher on TV screen (smaller ny) lifts particles higher into the 3D air & deeper over floor
  const y = 3.2 - clamp(ny, 0, 1) * 4.55;
  const z = -4.2 + clamp(ny, 0, 1) * 6.8 + (clamp(nz, 0, 1) - 0.5) * 2.2;
  return { x, y, z };
}

export class StardustPhysics {
  constructor(count = 22000) {
    this.count = 0;
    this.patronusEnabled = true;
    this.time = 0;

    // Active Patronus shockwaves (max 3 simultaneous)
    this.patronusWaves = [];

    // Per-frame telemetry for procedural jingling audio
    this.lastStirredEnergy = 0;
    this.lastDragSpeed = 0;
    this.lastActivePan = 0;
    this.lastAnyGathering = false;

    this.resize(count);
  }

  setPatronusEnabled(enabled) {
    this.patronusEnabled = Boolean(enabled);
    if (!this.patronusEnabled) {
      this.patronusWaves.length = 0;
    }
  }

  resize(newCount) {
    const count = Math.max(2000, Math.min(45000, Math.floor(newCount)));
    this.count = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.home = new Float32Array(count * 3);
    this.seed = new Float32Array(count);
    this.energy = new Float32Array(count);
    this.colorMix = new Float32Array(count); // 0 = warm gold, 0.5 = cyan-white, 1 = soft violet

    this.resetParticles();
  }

  resetParticles() {
    const count = this.count;
    const zSpan = FLOOR_Z_NEAR - FLOOR_Z_FAR;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      // Wide distribution filling the entire 3D perspective floor on 16:9 TVs
      // Slight trapezoidal widening toward the far edge so the horizon fills edge-to-edge
      const u = Math.random();
      const v = Math.random();
      const z = FLOOR_Z_FAR + v * zSpan;
      const depthScale = 1.0 + (FLOOR_Z_NEAR - z) / zSpan * 0.42;
      const x = (u - 0.5) * 2 * FLOOR_HALF_WIDTH * depthScale;

      // Subtle layered stardust thickness + cosmic ripple height
      const layerY =
        FLOOR_BASE_Y +
        Math.sin(x * 0.42) * Math.cos(z * 0.48) * 0.16 +
        (Math.random() - 0.5) * 0.24;

      this.home[i3] = x;
      this.home[i3 + 1] = layerY;
      this.home[i3 + 2] = z;

      this.pos[i3] = x;
      this.pos[i3 + 1] = layerY;
      this.pos[i3 + 2] = z;

      this.vel[i3] = 0;
      this.vel[i3 + 1] = 0;
      this.vel[i3 + 2] = 0;

      this.seed[i] = Math.random() * Math.PI * 2;
      this.energy[i] = 0;

      // Rich Aether Dust palette: mostly luminous gold & cyan-white with hints of violet
      const r = Math.random();
      if (r < 0.48) {
        this.colorMix[i] = Math.random() * 0.28; // Warm golden stardust
      } else if (r < 0.86) {
        this.colorMix[i] = 0.35 + Math.random() * 0.32; // Luminous cyan-white
      } else {
        this.colorMix[i] = 0.72 + Math.random() * 0.28; // Astral lavender-violet
      }
    }
    this.patronusWaves.length = 0;
  }

  /**
   * Triggers a radiant Patronus wave from (nx, ny) if Patronus casting is enabled.
   */
  castPatronus(nx = 0.5, ny = 0.5) {
    if (!this.patronusEnabled) return false;
    const origin = mapNormalizedHandTo3D(nx, ny, 0.5);
    this.patronusWaves.push({
      x: origin.x,
      y: Math.max(FLOOR_BASE_Y + 0.5, origin.y),
      z: origin.z,
      radius: 0.4,
      maxRadius: 22.0,
      strength: 1.0,
    });
    if (this.patronusWaves.length > 3) {
      this.patronusWaves.shift();
    }
    return true;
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

    // Advance Patronus shockwaves
    for (let w = this.patronusWaves.length - 1; w >= 0; w--) {
      const wave = this.patronusWaves[w];
      wave.radius += 11.5 * safeDt;
      wave.strength = Math.max(0, 1 - wave.radius / wave.maxRadius);
      if (wave.radius >= wave.maxRadius) {
        this.patronusWaves.splice(w, 1);
      }
    }

    const numHands = hands3D.length;
    const numWaves = this.patronusWaves.length;
    const damping = Math.pow(0.065, safeDt); // Silky viscous fluid damping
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
      let px = pos[i3];
      let py = pos[i3 + 1];
      let pz = pos[i3 + 2];

      let vx = vel[i3];
      let vy = vel[i3 + 1];
      let vz = vel[i3 + 2];
      let en = energy[i];

      const hx0 = home[i3];
      const hy0 = home[i3 + 1] + Math.sin(t * 1.15 + seed[i] + hx0 * 0.35) * 0.08;
      const hz0 = home[i3 + 2];

      // Gentle elastic return toward the 3D floor (weaker while strongly energized in mid-air)
      const returnK = 1.45 - en * 0.85;
      vx += (hx0 - px) * returnK * safeDt;
      vy += (hy0 - py) * (returnK * 1.15) * safeDt;
      vz += (hz0 - pz) * returnK * safeDt;

      // Apply Dumbledore fluid-drag & orb-gather forces from each tracked hand
      for (let h = 0; h < numHands; h++) {
        const hand = hands3D[h];
        const dx = hand.x - px;
        const dy = hand.y - py;
        const dz = hand.z - pz;
        const distSq = dx * dx + dy * dy + dz * dz;

        if (hand.state === 'gather') {
          // PINCH / FIST: Gather particles into a levitating, swirling 3D water-like orb
          const gatherR = 5.4;
          if (distSq < gatherR * gatherR) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1 - dist / gatherR;
            const orbRadius = 0.78 + (seed[i] % 0.45);
            const radialErr = dist - orbRadius;

            // Pull smoothly toward orb shell
            const pull = radialErr * (5.2 * falloff) * safeDt;
            vx += (dx / dist) * pull;
            vy += (dy / dist) * pull;
            vz += (dz / dist) * pull;

            // Swirling orbital current around the hand
            const swirl = 4.6 * falloff * safeDt;
            vx += (-dz / dist) * swirl;
            vz += (dx / dist) * swirl;
            vy += Math.sin(t * 3.5 + seed[i]) * 1.2 * falloff * safeDt;

            // Carry orb smoothly with hand velocity
            vx += hand.vx * 0.85 * falloff * safeDt * 6.5;
            vy += hand.vy * 0.85 * falloff * safeDt * 6.5;
            vz += (hand.vz || 0) * 0.65 * falloff * safeDt * 6.5;

            en = Math.min(1, en + falloff * 2.4 * safeDt);
          }
        } else {
          // OPEN HAND: Dumbledore Ministry-of-Magic viscous fluid ribbon dragging
          const dragR = 3.85;
          if (distSq < dragR * dragR) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1 - dist / dragR;
            const falloffSq = falloff * falloff;
            const handSpeed = Math.hypot(hand.vx, hand.vy, hand.vz || 0);

            // 1) Cohesive advection: drag particles along the hand's sweeping path
            const advect = (5.8 + handSpeed * 1.15) * falloffSq * safeDt;
            vx += hand.vx * advect;
            vy += hand.vy * advect;
            vz += (hand.vz || 0) * advect * 0.7;

            // 2) Graceful upward fluid lift & ribbon cohesion when sweeping
            const lift = (1.6 + Math.min(4.5, handSpeed * 1.35)) * falloffSq * safeDt;
            vy += lift;

            // Slight inward tether so ribbons stay lush and cohesive while dragged
            const tether = 1.65 * falloff * (1 - falloff) * safeDt;
            vx += (dx / dist) * tether;
            vz += (dz / dist) * tether;

            // 3) Curl-vortex swirl around hand motion
            const curl = (2.2 + handSpeed * 0.7) * falloffSq * safeDt;
            vx += (-dz / dist) * curl;
            vz += (dx / dist) * curl;

            en = Math.min(1, en + falloff * (0.8 + handSpeed * 0.65) * safeDt * 2.2);
          }
        }
      }

      // Apply active Patronus shockwave crests
      for (let w = 0; w < numWaves; w++) {
        const wave = this.patronusWaves[w];
        const dx = px - wave.x;
        const dz = pz - wave.z;
        const r = Math.hypot(dx, dz) + 0.001;
        const band = Math.abs(r - wave.radius);
        if (band < 1.85) {
          const crest = (1 - band / 1.85) * wave.strength;
          vy += crest * 15.5 * safeDt;
          vx += (dx / r) * crest * 4.8 * safeDt;
          vz += (dz / r) * crest * 4.8 * safeDt;
          en = Math.min(1, en + crest * 1.8);
        }
      }

      // Viscous damping & integration
      vx *= damping;
      vy *= damping;
      vz *= damping;

      px += vx * safeDt;
      py += vy * safeDt;
      pz += vz * safeDt;

      // Soft floor bounce so particles never sink under the floor plane
      if (py < FLOOR_BASE_Y - 0.35) {
        py = FLOOR_BASE_Y - 0.35;
        if (vy < 0) vy *= -0.28;
      }

      en = Math.max(0, en - safeDt * 0.65);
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
