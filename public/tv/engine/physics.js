/**
 * Tearable 3D Spread Stardust Fabric Physics Engine (O(N) Grid-Coupled Cloth/Fluid).
 *
 * - Particles are arranged as a lush, shimmering 3D fabric spread across the floor.
 * - Neighboring particles attract each other with tensile fabric springs so dragging any
 *   region smoothly pulls surrounding stardust along in fluid, billowing waves.
 * - Every held hand (`state === 'gather'`) grabs a coherent patch of fabric, cleanly
 *   SEPARATING (tearing) its outer boundary bonds from the main floor sheet so that
 *   each held hand lifts & carries its own independent flowing piece of fabric in 3D space.
 * - On release, separated fabric pieces drift gracefully back onto the 3D floor and
 *   self-heal their bonds back into the unified sheet.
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
  const y = 3.0 - clamp(ny, 0, 1) * 5.0;
  const z = -5.5 + clamp(ny, 0, 1) * 8.2 + (clamp(nz, 0, 1) - 0.5) * 1.4;
  return { x, y, z };
}

export class StardustPhysics {
  constructor(count = 24000) {
    this.count = 0;
    this.cols = 0;
    this.rows = 0;
    this.time = 0;

    // Maps string hand IDs to compact integer slots for per-hand fabric separation
    this.handKeyToSlot = new Map();
    this.nextHandSlot = 1;

    // Per-frame telemetry for procedural jingling audio
    this.lastStirredEnergy = 0;
    this.lastDragSpeed = 0;
    this.lastActivePan = 0;
    this.lastAnyGathering = false;

    this.resize(count);
  }

  getHandSlot(handKey) {
    const key = String(handKey ?? '0');
    let slot = this.handKeyToSlot.get(key);
    if (!slot) {
      slot = this.nextHandSlot++;
      if (this.nextHandSlot > 30000) {
        this.handKeyToSlot.clear();
        this.nextHandSlot = 1;
        slot = this.nextHandSlot++;
      }
      this.handKeyToSlot.set(key, slot);
    }
    return slot;
  }

  resize(targetCount) {
    const clamped = Math.max(2000, Math.min(65000, Math.floor(targetCount)));
    // Structured 2D fabric topology matching wide 16:9 perspective floor
    const cols = Math.max(40, Math.round(Math.sqrt(clamped * 1.85)));
    const rows = Math.max(20, Math.round(clamped / cols));
    const count = cols * rows;

    this.cols = cols;
    this.rows = rows;
    this.count = count;

    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.home = new Float32Array(count * 3);
    this.seed = new Float32Array(count);
    this.energy = new Float32Array(count);
    this.colorMix = new Float32Array(count);
    this.layer = new Float32Array(count);

    // Fabric topology & tearable seam buffers
    this.heldBy = new Int16Array(count); // 0 = main floor sheet, >0 = separated piece held by hand slot
    this.holdOffset = new Float32Array(count * 3); // Local offset inside the separated piece
    this.bondH = new Float32Array(count); // Bond to right neighbor (c+1, r)
    this.bondV = new Float32Array(count); // Bond to down neighbor (c, r+1)

    this.resetParticles();
  }

  resetParticles() {
    const { cols, rows, count } = this;
    const zSpan = FLOOR_Z_NEAR - FLOOR_Z_FAR;

    for (let r = 0; r < rows; r++) {
      const vNorm = r / Math.max(1, rows - 1);
      // Slight near-floor perspective density bias
      const v = Math.pow(vNorm, 0.92);
      const zBase = FLOOR_Z_FAR + v * zSpan;
      const depthScale = 1.0 + ((FLOOR_Z_NEAR - zBase) / zSpan) * 0.62;
      const rowHalfW = FLOOR_HALF_WIDTH * depthScale;

      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const i3 = i * 3;
        const uNorm = c / Math.max(1, cols - 1);

        // Organic micro-jitter so fabric looks like shimmering stardust rather than a rigid grid
        const jitterX = (Math.random() - 0.5) * ((rowHalfW * 2) / cols) * 0.85;
        const jitterZ = (Math.random() - 0.5) * (zSpan / rows) * 0.85;
        const x = (uNorm - 0.5) * 2 * rowHalfW + jitterX;
        const z = zBase + jitterZ;

        const isFloorMist = Math.random() < 0.11;
        const ripple = Math.sin(x * 0.34) * Math.cos(z * 0.38) * 0.07;
        const y = isFloorMist
          ? FLOOR_BASE_Y + 0.05 + Math.random() * 0.18 + ripple
          : FLOOR_BASE_Y + (Math.random() - 0.5) * 0.07 + ripple;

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
        this.layer[i] = isFloorMist ? 1 : 0;
        this.colorMix[i] = Math.random();

        this.heldBy[i] = 0;
        this.bondH[i] = 1.0;
        this.bondV[i] = 1.0;
      }
    }
    this.handKeyToSlot.clear();
    this.nextHandSlot = 1;
  }

  /**
   * Returns count of particles currently separated into held fabric pieces (useful for tests/HUD).
   */
  getSeparatedCount() {
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.heldBy[i] > 0) n++;
    }
    return n;
  }

  /**
   * Advances the 3D stardust fabric simulation by `dt` seconds.
   *
   * @param {number} dt
   * @param {Array<{ id?: string, x: number, y: number, z: number, vx: number, vy: number, vz?: number, state: 'open'|'gather' }>} hands3D
   */
  step(dt, hands3D = []) {
    const safeDt = clamp(dt, 0.004, 0.036);
    this.time += safeDt;

    const { cols, rows, count, pos, vel, home, seed, energy, layer, heldBy, holdOffset, bondH, bondV } =
      this;

    // 1) Resolve active held hand slots and release pieces for any hand no longer holding
    const activeGatherSlots = new Map(); // slot -> hand object
    const openHands = [];

    let maxHandSpeed = 0;
    let weightedPan = 0;
    let anyGathering = false;

    for (let h = 0; h < hands3D.length; h++) {
      const hand = hands3D[h];
      const sp = Math.hypot(hand.vx || 0, hand.vy || 0, hand.vz || 0);
      if (sp > maxHandSpeed) {
        maxHandSpeed = sp;
        weightedPan = clamp(hand.x / 9.5, -1, 1);
      }

      if (hand.state === 'gather') {
        anyGathering = true;
        const slot = this.getHandSlot(hand.id ?? h);
        activeGatherSlots.set(slot, hand);
      } else {
        openHands.push(hand);
      }
    }

    // Release any fabric piece whose hand opened or disappeared
    for (let i = 0; i < count; i++) {
      const owner = heldBy[i];
      if (owner > 0 && !activeGatherSlots.has(owner)) {
        heldBy[i] = 0;
      }
    }

    // For each actively held hand: if it hasn't separated a piece yet (or is sweeping near free fabric),
    // claim a coherent patch of fabric around it so EVERY held hand separates its own piece!
    for (const [slot, hand] of activeGatherSlots.entries()) {
      const grabR = 2.65;
      const grabRSq = grabR * grabR;
      let ownedCount = 0;

      // Count how many particles this hand already owns
      for (let i = 0; i < count; i++) {
        if (heldBy[i] === slot) ownedCount++;
      }

      // Claim a fresh piece of fabric if this hand doesn't hold one yet (cap ~9% of sheet per hand)
      const maxPatch = Math.max(120, Math.floor(count * 0.075));
      if (ownedCount < 25) {
        for (let i = 0; i < count && ownedCount < maxPatch; i++) {
          if (heldBy[i] !== 0) continue;
          const i3 = i * 3;
          const dx = pos[i3] - hand.x;
          const dy = pos[i3 + 1] - hand.y;
          const dz = pos[i3 + 2] - hand.z;
          // Slightly generous vertical reach so holding above the floor peels the fabric right up
          const dSq = dx * dx + dy * dy * 0.35 + dz * dz;
          if (dSq < grabRSq) {
            heldBy[i] = slot;
            // Store cohesive local cloth offset around the hand
            holdOffset[i3] = dx * 0.72;
            holdOffset[i3 + 1] = clamp(dy * 0.32, -0.75, 0.75);
            holdOffset[i3 + 2] = dz * 0.72;
            ownedCount++;
          }
        }
      }
    }

    // 2) Inter-particle fabric attraction springs (O(N) 4-neighbor tensile cohesion)
    //    Also tears seam bonds where heldBy[a] !== heldBy[b], and self-heals released bonds!
    const fabricStiffness = 18.0 * safeDt;
    const healRate = 0.65 * safeDt;

    for (let r = 0; r < rows; r++) {
      const rowBase = r * cols;
      for (let c = 0; c < cols; c++) {
        const i = rowBase + c;
        const i3 = i * 3;
        const ownerI = heldBy[i];

        // Horizontal bond: i <-> i + 1
        if (c + 1 < cols) {
          const j = i + 1;
          if (ownerI !== heldBy[j]) {
            // Separate cleanly along the boundary of every held fabric piece!
            bondH[i] = 0;
          } else {
            let b = bondH[i];
            if (b < 1.0) {
              b = Math.min(1.0, b + healRate);
              bondH[i] = b;
            }
            if (b > 0.02) {
              const j3 = j * 3;
              const k = fabricStiffness * b;
              const restDx = home[j3] - home[i3];
              const restDz = home[j3 + 2] - home[i3 + 2];
              const ex = pos[j3] - pos[i3] - restDx;
              const ey = pos[j3 + 1] - pos[i3 + 1];
              const ez = pos[j3 + 2] - pos[i3 + 2] - restDz;

              const fx = ex * k;
              const fy = ey * k;
              const fz = ez * k;

              vel[i3] += fx;
              vel[i3 + 1] += fy;
              vel[i3 + 2] += fz;
              vel[j3] -= fx;
              vel[j3 + 1] -= fy;
              vel[j3 + 2] -= fz;
            }
          }
        }

        // Vertical bond: i <-> i + cols
        if (r + 1 < rows) {
          const j = i + cols;
          if (ownerI !== heldBy[j]) {
            bondV[i] = 0;
          } else {
            let b = bondV[i];
            if (b < 1.0) {
              b = Math.min(1.0, b + healRate);
              bondV[i] = b;
            }
            if (b > 0.02) {
              const j3 = j * 3;
              const k = fabricStiffness * b;
              const restDx = home[j3] - home[i3];
              const restDz = home[j3 + 2] - home[i3 + 2];
              const ex = pos[j3] - pos[i3] - restDx;
              const ey = pos[j3 + 1] - pos[i3 + 1];
              const ez = pos[j3 + 2] - pos[i3 + 2] - restDz;

              const fx = ex * k;
              const fy = ey * k;
              const fz = ez * k;

              vel[i3] += fx;
              vel[i3 + 1] += fy;
              vel[i3 + 2] += fz;
              vel[j3] -= fx;
              vel[j3 + 1] -= fy;
              vel[j3 + 2] -= fz;
            }
          }
        }
      }
    }

    // 3) Integrate hand forces, floor anchoring, and silky fluid damping
    const damping = Math.pow(0.055, safeDt);
    const t = this.time;
    const numOpen = openHands.length;
    let stirredSum = 0;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      let px = pos[i3];
      let py = pos[i3 + 1];
      let pz = pos[i3 + 2];

      let vx = vel[i3];
      let vy = vel[i3 + 1];
      let vz = vel[i3 + 2];
      let en = energy[i];

      const s = seed[i];
      const owner = heldBy[i];

      if (owner > 0) {
        // SEPARATED FABRIC PIECE: billows fluidly with its holding hand
        const hand = activeGatherSlots.get(owner);
        const waveY = Math.sin(t * 3.2 + s + holdOffset[i3] * 1.4) * 0.14;
        const targetX = hand.x + holdOffset[i3];
        const targetY = hand.y + holdOffset[i3 + 1] + waveY;
        const targetZ = hand.z + holdOffset[i3 + 2];

        const followK = 22.0 * safeDt;
        vx += (targetX - px) * followK + (hand.vx || 0) * 0.35 * safeDt * 12.0;
        vy += (targetY - py) * followK + (hand.vy || 0) * 0.35 * safeDt * 12.0;
        vz += (targetZ - pz) * followK + (hand.vz || 0) * 0.25 * safeDt * 12.0;

        en = Math.min(1, en + 2.4 * safeDt);
      } else {
        // INTACT FLOOR FABRIC: gently rests on 3D floor & ripples smoothly under open hand sweeps
        const lyr = layer[i];
        const hx0 = home[i3];
        const hy0 =
          home[i3 + 1] +
          (lyr > 0.5
            ? Math.sin(t * 0.85 + s) * 0.05
            : Math.sin(t * 1.1 + s + hx0 * 0.3) * 0.03);
        const hz0 = home[i3 + 2];

        const returnK = Math.max(0.45, 1.85 - en * 1.05);
        vx += (hx0 - px) * returnK * safeDt;
        vy += (hy0 - py) * (returnK * 1.3) * safeDt;
        vz += (hz0 - pz) * returnK * safeDt;

        for (let h = 0; h < numOpen; h++) {
          const hand = openHands[h];
          const dx = hand.x - px;
          const dy = hand.y - py;
          const dz = hand.z - pz;
          const distSq = dx * dx + dy * dy * 0.65 + dz * dz;
          const dragR = 4.4;

          if (distSq < dragR * dragR) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1 - dist / dragR;
            const falloffSq = falloff * falloff;
            const handSpeed = Math.hypot(hand.vx || 0, hand.vy || 0, hand.vz || 0);

            // Fluid advection pulls fabric smoothly along hand motion; neighbor springs carry the sheet!
            const advect = (5.8 + handSpeed * 1.15) * falloffSq * safeDt;
            vx += (hand.vx || 0) * advect;
            vy += (hand.vy || 0) * advect;
            vz += (hand.vz || 0) * advect * 0.65;

            // Gentle billowing lift off the floor
            const lift = (1.1 + Math.min(4.2, handSpeed * 1.15)) * falloffSq * safeDt;
            vy += lift;

            // Subtle fluid swirl
            const curl = (1.4 + handSpeed * 0.45) * falloffSq * safeDt;
            vx += (-dz / dist) * curl;
            vz += (dx / dist) * curl;

            en = Math.min(1, en + falloff * (0.7 + handSpeed * 0.65) * safeDt * 2.2);
          }
        }
      }

      vx *= damping;
      vy *= damping;
      vz *= damping;

      // Clamp extreme velocities so fabric springs never explode on sudden jumps
      const maxV = 26.0;
      vx = clamp(vx, -maxV, maxV);
      vy = clamp(vy, -maxV, maxV);
      vz = clamp(vz, -maxV, maxV);

      px += vx * safeDt;
      py += vy * safeDt;
      pz += vz * safeDt;

      if (py < FLOOR_BASE_Y - 0.12) {
        py = FLOOR_BASE_Y - 0.12;
        if (vy < 0) vy *= -0.2;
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
