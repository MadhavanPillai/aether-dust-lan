/**
 * Ultra-lightweight WebGL 3D Stardust Floor Renderer + Transparent 3D Ghost Hand Cursor.
 *
 * Designed specifically for smooth 60 FPS operation on Smart TV browsers:
 * - Zero heavy 3D engine bundle or multi-pass bloom overhead.
 * - Single-pass additive-glow GLSL point sprites (works on WebGL2 and WebGL1).
 * - Automatic DPR cap (<= 1.5) to stay silky on 4K TV displays.
 * - Renders a small, semi-transparent ethereal hand cursor in 3D space showing ONLY
 *   the hand's live movement and pose (open / gather).
 */

const VERTEX_SHADER_SRC = `
attribute vec3 aPos;
attribute float aColorMix;
attribute float aEnergy;
attribute float aSeed;

uniform mat4 uViewProj;
uniform float uTime;
uniform float uPointScale;
uniform float uPatronusBoost;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 clip = uViewProj * vec4(aPos, 1.0);
  gl_Position = clip;

  float depth = max(1.2, clip.w);
  float twinkle = 0.78 + 0.22 * sin(uTime * 2.6 + aSeed * 3.1);
  float boost = 1.0 + aEnergy * 0.95;

  gl_PointSize = clamp((uPointScale * (0.9 + aEnergy * 0.65) * twinkle) / depth, 1.5, 22.0);

  // Cosmic Aether Dust palette: warm gold -> luminous cyan-white -> astral violet
  vec3 gold = vec3(1.0, 0.80, 0.42);
  vec3 cyan = vec3(0.54, 0.91, 1.0);
  vec3 violet = vec3(0.84, 0.62, 1.0);
  vec3 patronusSilver = vec3(0.82, 0.96, 1.0);

  vec3 baseCol = aColorMix < 0.5
    ? mix(gold, cyan, aColorMix * 2.0)
    : mix(cyan, violet, (aColorMix - 0.5) * 2.0);

  // Energized dragged particles glow hotter & brighter like luminous liquid starlight
  vec3 hotCol = mix(baseCol, vec3(1.0, 0.98, 0.92), aEnergy * 0.55);
  vColor = mix(hotCol, patronusSilver, uPatronusBoost * aEnergy * 0.65);

  float distFade = clamp(1.38 - depth * 0.048, 0.22, 1.0);
  vAlpha = clamp((0.52 + aEnergy * 0.48) * twinkle * distFade * boost, 0.12, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float r2 = dot(c, c);
  if (r2 > 0.25) discard;

  // Soft star-core + additive glow halo (no heavy bloom pass needed!)
  float core = exp(-r2 * 24.0);
  float halo = exp(-r2 * 7.5) * 0.55;
  float intensity = core + halo;

  gl_FragColor = vec4(vColor * intensity, vAlpha * intensity);
}
`;

// Compact 11-joint ghost-hand bone pairs (indices into the 11-joint UDP array)
// 0:wrist, 1:thumbMcp, 2:thumbTip, 3:idxMcp, 4:idxTip, 5:midMcp, 6:midTip, 7:ringMcp, 8:ringTip, 9:pinkyMcp, 10:pinkyTip
const GHOST_BONES = [
  [0, 1], [1, 2],
  [0, 3], [3, 4],
  [0, 5], [5, 6],
  [0, 7], [7, 8],
  [0, 9], [9, 10],
  [3, 5], [5, 7], [7, 9],
];

// Default fallback open-hand silhouette (11 x,y pairs relative to palm center)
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

    this.uViewProj = gl.getUniformLocation(program, 'uViewProj');
    this.uTime = gl.getUniformLocation(program, 'uTime');
    this.uPointScale = gl.getUniformLocation(program, 'uPointScale');
    this.uPatronusBoost = gl.getUniformLocation(program, 'uPatronusBoost');

    this.bufPos = gl.createBuffer();
    this.bufColorMix = gl.createBuffer();
    this.bufEnergy = gl.createBuffer();
    this.bufSeed = gl.createBuffer();

    this.staticUploadedCount = 0;

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  }

  resize() {
    // Cap DPR at 1.5 so 4K TV browsers stay locked at 60 FPS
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
    const proj = createPerspectiveMat4((50 * Math.PI) / 180, aspect, 0.2, 60);
    const view = createLookAtMat4([0, 4.15, 8.8], [0, -0.85, -1.2], [0, 1, 0]);
    this.viewProj = mulMat4(proj, view);
  }

  /**
   * Projects a 3D world coordinate into 2D overlay canvas pixels.
   */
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
    gl.clearColor(0.02, 0.027, 0.07, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);

    // Upload static attributes only when particle count changes
    if (this.staticUploadedCount !== physics.count) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufColorMix);
      gl.bufferData(gl.ARRAY_BUFFER, physics.colorMix, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufSeed);
      gl.bufferData(gl.ARRAY_BUFFER, physics.seed, gl.STATIC_DRAW);

      this.staticUploadedCount = physics.count;
    }

    // Dynamic position & energy buffers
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

    const patronusBoost = physics.patronusWaves.length > 0 ? physics.patronusWaves[0].strength : 0;
    const pointScale = 58.0 * this.dpr * (this.height / 720);

    gl.uniformMatrix4fv(this.uViewProj, false, this.viewProj);
    gl.uniform1f(this.uTime, physics.time);
    gl.uniform1f(this.uPointScale, pointScale);
    gl.uniform1f(this.uPatronusBoost, patronusBoost);

    gl.drawArrays(gl.POINTS, 0, physics.count);

    // Draw small transparent 3D ghost hand cursor(s) + calibration target on the lightweight 2D overlay
    this.renderOverlay(hands3D, calibrationState);
  }

  renderOverlay(hands3D, calibrationState) {
    const ctx = this.ctx2d;
    const pw = this.overlayCanvas.width;
    const ph = this.overlayCanvas.height;
    ctx.clearRect(0, 0, pw, ph);

    // 1) Small transparent 3D hand cursor(s)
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
      const strokeRgb = isGather ? '248, 208, 122' : '150, 232, 255';

      ctx.save();
      ctx.translate(proj.x, proj.y);

      // Soft translucent palm aura
      const auraR = scale * (isGather ? 1.15 : 0.95);
      const grad = ctx.createRadialGradient(0, 0, 1, 0, 0, auraR);
      grad.addColorStop(0, `rgba(${strokeRgb}, 0.22)`);
      grad.addColorStop(0.55, `rgba(${strokeRgb}, 0.08)`);
      grad.addColorStop(1, `rgba(${strokeRgb}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, auraR, 0, Math.PI * 2);
      ctx.fill();

      // Delicate semi-transparent hand skeleton cursor (only hand movement, no video!)
      ctx.strokeStyle = `rgba(${strokeRgb}, 0.38)`;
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

      // Tiny translucent fingertip pearls
      ctx.fillStyle = `rgba(255, 255, 255, 0.44)`;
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

    // 2) Active 5-Point TV Calibration target reticle
    if (calibrationState?.active && calibrationState.target) {
      const tx = calibrationState.target.x * pw;
      const ty = calibrationState.target.y * ph;
      const pulse = 1 + Math.sin(performance.now() * 0.008) * 0.14;
      const r = 28 * this.dpr * pulse;

      ctx.save();
      ctx.strokeStyle = 'rgba(248, 208, 122, 0.92)';
      ctx.lineWidth = 3 * this.dpr;
      ctx.beginPath();
      ctx.arc(tx, ty, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(248, 208, 122, 0.95)';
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
