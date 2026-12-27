/**
 * Ultra-lightweight WebGL 3D Stardust & Floating Bokeh Mist Renderer + Transparent 3D Hand Cursor.
 *
 * Inspired by the Wizardmore atmospheric particle field (without Patronus):
 * - Pitch-obsidian / midnight-teal void with heavy distance fog falloff.
 * - Layer 0 (Floor & Dragged Ribbon Stardust): crisp sparkling ice-cyan (#7ee0ff),
 *   electric cerulean (#33a3d6), and deep sapphire (#1b5c85) specks that ignite into
 *   bright silvery-white cores with electric-blue halos when dragged.
 * - Layer 1 (Floating Bokeh / Mist Motes): larger (10–26 px), ultra-soft Gaussian
 *   radial-falloff translucent teal/cyan orbs (#3aa0b8–#5ec8db) drifting in 3D depth.
 * - Layer 2 (Upper Canopy Pinpoints): fine distant pale-white / ice-blue stars.
 */

const VERTEX_SHADER_SRC = `
attribute vec3 aPos;
attribute float aColorMix;
attribute float aEnergy;
attribute float aSeed;
attribute float aLayer;

uniform mat4 uViewProj;
uniform float uTime;
uniform float uPointScale;

varying vec3 vColor;
varying float vAlpha;
varying float vLayer;

void main() {
  vec4 clip = uViewProj * vec4(aPos, 1.0);
  gl_Position = clip;

  float depth = max(1.2, clip.w);
  float twinkle = 0.76 + 0.24 * sin(uTime * 2.4 + aSeed * 3.7);
  vLayer = aLayer;

  // Heavy atmospheric distance fog like Wizardmore's dark forest void
  float fog = clamp(1.32 - depth * 0.052, 0.14, 1.0);

  if (aLayer > 1.5) {
    // Layer 2: Distant upper canopy pinpoints (crisp, tiny 1.5 - 3.5 px)
    gl_PointSize = clamp((24.0 * twinkle) / depth, 1.4, 3.6);
    vColor = mix(vec3(0.60, 0.72, 0.83), vec3(0.84, 0.91, 0.96), aColorMix);
    vAlpha = clamp(0.42 * twinkle * fog, 0.10, 0.65);
  } else if (aLayer > 0.5) {
    // Layer 1: Larger soft floating bokeh / mist motes (8 - 28 px translucent teal/cyan)
    float moteScale = 2.6 + 1.4 * fract(aSeed * 1.73);
    gl_PointSize = clamp((uPointScale * moteScale * (1.0 + aEnergy * 0.45)) / depth, 6.0, 32.0);
    vec3 teal = vec3(0.22, 0.63, 0.72);
    vec3 cyanAura = vec3(0.37, 0.80, 0.88);
    vec3 brightCore = vec3(0.75, 0.95, 1.0);
    vec3 baseMote = mix(teal, cyanAura, aColorMix);
    vColor = mix(baseMote, brightCore, aEnergy * 0.55);
    vAlpha = clamp((0.24 + aEnergy * 0.34) * twinkle * fog, 0.08, 0.68);
  } else {
    // Layer 0: Dense 3D floor stardust & dragged sparkling ribbon
    float sizeJitter = 0.75 + 0.55 * fract(aSeed * 2.17);
    gl_PointSize = clamp((uPointScale * sizeJitter * (0.95 + aEnergy * 0.85) * twinkle) / depth, 1.5, 20.0);

    vec3 deepSapphire = vec3(0.11, 0.36, 0.54);
    vec3 cerulean = vec3(0.20, 0.64, 0.86);
    vec3 iceCyan = vec3(0.50, 0.88, 1.0);
    vec3 electricHalo = vec3(0.24, 0.68, 1.0);

    vec3 baseCol = aColorMix < 0.45
      ? mix(deepSapphire, cerulean, aColorMix / 0.45)
      : mix(cerulean, iceCyan, (aColorMix - 0.45) / 0.55);

    // Energized dragged particles flare to silvery-white core + electric cerulean halo
    vec3 flared = mix(electricHalo, vec3(0.95, 0.99, 1.0), 0.58 + aEnergy * 0.42);
    vColor = mix(baseCol, flared, aEnergy * 0.85);
    vAlpha = clamp((0.46 + aEnergy * 0.54) * twinkle * fog, 0.12, 1.0);
  }
}
`;

const FRAGMENT_SHADER_SRC = `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;
varying float vLayer;

void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float r2 = dot(c, c);
  if (r2 > 0.25) discard;

  float intensity;
  if (vLayer > 0.5 && vLayer < 1.5) {
    // Ultra-soft Gaussian bokeh / mist mote falloff
    float softBody = exp(-r2 * 10.5);
    float faintCore = exp(-r2 * 32.0) * 0.32;
    intensity = softBody * 0.78 + faintCore;
  } else {
    // Crisp starlight core + luminous cerulean halo
    float core = exp(-r2 * 28.0);
    float halo = exp(-r2 * 8.5) * 0.48;
    intensity = core + halo;
  }

  gl_FragColor = vec4(vColor * intensity, vAlpha * intensity);
}
`;

// Compact 11-joint ghost-hand bone pairs
const GHOST_BONES = [
  [0, 1], [1, 2],
  [0, 3], [3, 4],
  [0, 5], [5, 6],
  [0, 7], [7, 8],
  [0, 9], [9, 10],
  [3, 5], [5, 7], [7, 9],
];

const DEFAULT_OPEN_JOINTS = [
  0.0, 1.0,
  -0.55, 0.55, -0.95, 0.05,
  -0.42, 0.05, -0.52, -0.95,
  -0.08, -0.02, -0.08, -1.08,
  0.25, 0.04, 0.30, -0.98,
  0.55, 0.18, 0.68, -0.72,
];

const DEFAULT_GATHER_JOINTS = [
  0.0, 0.95,
  -0.42, 0.45, -0.22, -0.08,
  -0.32, 0.06, -0.18, -0.18,
  -0.05, 0.02, -0.02, -0.22,
  0.22, 0.06, 0.16, -0.16,
  0.44, 0.18, 0.34, -0.06,
];

function createPerspectiveMat4(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function createLookAtMat4(eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mulMat4(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

export class AetherRenderer {
  constructor(glCanvas, overlayCanvas) {
    this.glCanvas = glCanvas;
    this.overlayCanvas = overlayCanvas;
    this.ctx2d = overlayCanvas.getContext('2d');

    const opts = {
      alpha: true,
      antialias: false,
      depth: false,
      powerPreference: 'high-performance',
      premultipliedAlpha: false,
    };
    this.gl =
      glCanvas.getContext('webgl2', opts) ||
      glCanvas.getContext('webgl', opts) ||
      glCanvas.getContext('experimental-webgl', opts);

    if (!this.gl) {
      throw new Error('WebGL is not supported in this browser.');
    }

    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.viewProj = new Float32Array(16);

    this.initProgram();
    this.resize();
  }

  compileShader(type, src) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${log}`);
    }
    return shader;
  }

  initProgram() {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`);
    }

    this.program = program;
    this.locPos = gl.getAttribLocation(program, 'aPos');
    this.locColorMix = gl.getAttribLocation(program, 'aColorMix');
    this.locEnergy = gl.getAttribLocation(program, 'aEnergy');
    this.locSeed = gl.getAttribLocation(program, 'aSeed');
    this.locLayer = gl.getAttribLocation(program, 'aLayer');

    this.uViewProj = gl.getUniformLocation(program, 'uViewProj');
    this.uTime = gl.getUniformLocation(program, 'uTime');
    this.uPointScale = gl.getUniformLocation(program, 'uPointScale');

    this.bufPos = gl.createBuffer();
    this.bufColorMix = gl.createBuffer();
    this.bufEnergy = gl.createBuffer();
    this.bufSeed = gl.createBuffer();
    this.bufLayer = gl.createBuffer();

    this.staticUploadedCount = 0;

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const rect = this.glCanvas.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));

    const pw = Math.floor(this.width * this.dpr);
    const ph = Math.floor(this.height * this.dpr);
    if (this.glCanvas.width !== pw || this.glCanvas.height !== ph) {
      this.glCanvas.width = pw;
      this.glCanvas.height = ph;
      this.overlayCanvas.width = pw;
      this.overlayCanvas.height = ph;
    }

    this.gl.viewport(0, 0, pw, ph);

    const aspect = this.width / this.height;
    const proj = createPerspectiveMat4((48 * Math.PI) / 180, aspect, 0.2, 65);
    // Low-angle perspective: keeps the entire 3D stardust floor in the lower half of the TV
    // with clean dark space above for lifting ribbons and orbs.
    const view = createLookAtMat4([0, 3.2, 9.5], [0, 1.35, -2.0], [0, 1, 0]);
    this.viewProj = mulMat4(proj, view);
  }

  projectToScreen(x, y, z) {
    const m = this.viewProj;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.1) return null;
    const ndcX = cx / cw;
    const ndcY = cy / cw;
    return {
      x: (ndcX * 0.5 + 0.5) * this.width * this.dpr,
      y: (-ndcY * 0.5 + 0.5) * this.height * this.dpr,
      depth: cw,
    };
  }

  render(physics, hands3D = [], calibrationState = null) {
    const gl = this.gl;
    // Pitch-obsidian midnight-teal backdrop matching Wizardmore atmosphere
    gl.clearColor(0.008, 0.02, 0.04, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);

    if (this.staticUploadedCount !== physics.count) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufColorMix);
      gl.bufferData(gl.ARRAY_BUFFER, physics.colorMix, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufSeed);
      gl.bufferData(gl.ARRAY_BUFFER, physics.seed, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufLayer);
      gl.bufferData(gl.ARRAY_BUFFER, physics.layer, gl.STATIC_DRAW);

      this.staticUploadedCount = physics.count;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPos);
    gl.bufferData(gl.ARRAY_BUFFER, physics.pos, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.locPos);
    gl.vertexAttribPointer(this.locPos, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufEnergy);
    gl.bufferData(gl.ARRAY_BUFFER, physics.energy, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.locEnergy);
    gl.vertexAttribPointer(this.locEnergy, 1, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufColorMix);
    gl.enableVertexAttribArray(this.locColorMix);
    gl.vertexAttribPointer(this.locColorMix, 1, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufSeed);
    gl.enableVertexAttribArray(this.locSeed);
    gl.vertexAttribPointer(this.locSeed, 1, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufLayer);
    gl.enableVertexAttribArray(this.locLayer);
    gl.vertexAttribPointer(this.locLayer, 1, gl.FLOAT, false, 0, 0);

    const pointScale = 54.0 * this.dpr * (this.height / 720);

    gl.uniformMatrix4fv(this.uViewProj, false, this.viewProj);
    gl.uniform1f(this.uTime, physics.time);
    gl.uniform1f(this.uPointScale, pointScale);

    gl.drawArrays(gl.POINTS, 0, physics.count);

    this.renderOverlay(hands3D, calibrationState);
  }

  renderOverlay(hands3D, calibrationState) {
    const ctx = this.ctx2d;
    const pw = this.overlayCanvas.width;
    const ph = this.overlayCanvas.height;
    ctx.clearRect(0, 0, pw, ph);

    // Small transparent 3D hand cursor(s)
    for (let i = 0; i < hands3D.length; i++) {
      const hand = hands3D[i];
      const proj = this.projectToScreen(hand.x, hand.y, hand.z);
      if (!proj) continue;

      const scale = Math.max(18, Math.min(48, (320 / proj.depth) * this.dpr));
      const joints =
        Array.isArray(hand.joints) && hand.joints.length >= 22
          ? hand.joints
          : hand.state === 'gather'
            ? DEFAULT_GATHER_JOINTS
            : DEFAULT_OPEN_JOINTS;

      const isGather = hand.state === 'gather';
      const strokeRgb = isGather ? '220, 245, 255' : '126, 224, 255';

      ctx.save();
      ctx.translate(proj.x, proj.y);

      const auraR = scale * (isGather ? 1.25 : 0.95);
      const grad = ctx.createRadialGradient(0, 0, 1, 0, 0, auraR);
      grad.addColorStop(0, `rgba(${strokeRgb}, 0.24)`);
      grad.addColorStop(0.55, `rgba(${strokeRgb}, 0.08)`);
      grad.addColorStop(1, `rgba(${strokeRgb}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, auraR, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(${strokeRgb}, 0.36)`;
      ctx.lineWidth = Math.max(1.5, 2.2 * this.dpr);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      ctx.beginPath();
      for (let b = 0; b < GHOST_BONES.length; b++) {
        const [aIdx, bIdx] = GHOST_BONES[b];
        const ax = joints[aIdx * 2] * scale * 0.72;
        const ay = joints[aIdx * 2 + 1] * scale * 0.72;
        const bx = joints[bIdx * 2] * scale * 0.72;
        const by = joints[bIdx * 2 + 1] * scale * 0.72;
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();

      ctx.fillStyle = 'rgba(235, 250, 255, 0.45)';
      const tips = [2, 4, 6, 8, 10];
      const dotR = Math.max(1.8, 2.5 * this.dpr);
      for (let t = 0; t < tips.length; t++) {
        const idx = tips[t];
        const tx = joints[idx * 2] * scale * 0.72;
        const ty = joints[idx * 2 + 1] * scale * 0.72;
        ctx.beginPath();
        ctx.arc(tx, ty, dotR, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    // Active 5-Point TV Calibration target reticle
    if (calibrationState?.active && calibrationState.target) {
      const tx = calibrationState.target.x * pw;
      const ty = calibrationState.target.y * ph;
      const pulse = 1 + Math.sin(performance.now() * 0.008) * 0.14;
      const r = 28 * this.dpr * pulse;

      ctx.save();
      ctx.strokeStyle = 'rgba(126, 224, 255, 0.92)';
      ctx.lineWidth = 3 * this.dpr;
      ctx.beginPath();
      ctx.arc(tx, ty, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(220, 245, 255, 0.95)';
      ctx.beginPath();
      ctx.arc(tx, ty, 5 * this.dpr, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `600 ${Math.round(16 * this.dpr)}px system-ui, sans-serif`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(
        `${calibrationState.stepLabel || 'Target'} (${(calibrationState.stepIndex || 0) + 1}/${calibrationState.totalSteps || 5})`,
        tx,
        ty + r + 24 * this.dpr,
      );
      ctx.restore();
    }
  }
}
