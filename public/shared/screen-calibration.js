/**
 * 2D Projective Screen Calibration (Bottom-Center TV Preset + 4-Corner + Center Homography)
 *
 * Maps mobile/webcam hand coordinates (u, v) in normalized camera space [0, 1]^2
 * onto normalized TV / display coordinates (x, y) in [0, 1]^2.
 */

export const CORNER_INSET = 0.05;

export const CALIBRATION_STEPS = [
  {
    key: 'tl',
    short: 'TL',
    label: 'Top-Left Corner',
    target: { x: CORNER_INSET, y: CORNER_INSET },
    prompt: 'Hold your hand toward the TOP-LEFT of the TV',
  },
  {
    key: 'tr',
    short: 'TR',
    label: 'Top-Right Corner',
    target: { x: 1 - CORNER_INSET, y: CORNER_INSET },
    prompt: 'Hold your hand toward the TOP-RIGHT of the TV',
  },
  {
    key: 'br',
    short: 'BR',
    label: 'Bottom-Right Corner',
    target: { x: 1 - CORNER_INSET, y: 1 - CORNER_INSET },
    prompt: 'Hold your hand toward the BOTTOM-RIGHT of the TV',
  },
  {
    key: 'bl',
    short: 'BL',
    label: 'Bottom-Left Corner',
    target: { x: CORNER_INSET, y: 1 - CORNER_INSET },
    prompt: 'Hold your hand toward the BOTTOM-LEFT of the TV',
  },
  {
    key: 'center',
    short: 'C',
    label: 'Screen Center',
    target: { x: 0.5, y: 0.5 },
    prompt: 'Hold your hand comfortably at the CENTER of the TV',
  },
];

export const CALIBRATION_STEP_MAP = Object.fromEntries(
  CALIBRATION_STEPS.map((s) => [s.key, s]),
);

const CORNER_KEYS = ['tl', 'tr', 'br', 'bl'];

function isValidPoint(p) {
  return Boolean(
    p &&
      typeof p.x === 'number' &&
      typeof p.y === 'number' &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y),
  );
}

export function validateCornerQuad(points) {
  for (const key of CORNER_KEYS) {
    if (!isValidPoint(points?.[key])) {
      return { ok: false, error: `Missing calibration corner: ${key.toUpperCase()}` };
    }
  }

  const quad = [points.tl, points.tr, points.br, points.bl];
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  const absArea = Math.abs(area2) * 0.5;
  if (absArea < 0.0025) {
    return {
      ok: false,
      error: 'Calibrated area is too small — spread your hand farther across the TV corners.',
    };
  }

  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) {
      return {
        ok: false,
        error: 'Corners are nearly collinear — capture all 4 distinct corners.',
      };
    }
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) {
      return {
        ok: false,
        error: 'Corners appear crossed — re-capture TL -> TR -> BR -> BL in order.',
      };
    }
  }

  return { ok: true, area: absArea };
}

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;

    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

function mulMat3(A, B) {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        A[r * 3 + 0] * B[0 * 3 + c] +
        A[r * 3 + 1] * B[1 * 3 + c] +
        A[r * 3 + 2] * B[2 * 3 + c];
    }
  }
  return out;
}

export function invertMat3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;

  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) return null;
  const invDet = 1 / det;
  return [
    A * invDet, D * invDet, G * invDet,
    B * invDet, E * invDet, H * invDet,
    C * invDet, F * invDet, I * invDet,
  ];
}

function computeNormalizationTransform(pts) {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;

  let avgDist = 0;
  for (const p of pts) {
    avgDist += Math.hypot(p.x - mx, p.y - my);
  }
  avgDist /= n;
  const scale = avgDist > 1e-8 ? Math.SQRT2 / avgDist : 1;

  const T = [scale, 0, -scale * mx, 0, scale, -scale * my, 0, 0, 1];
  const invT = [1 / scale, 0, mx, 0, 1 / scale, my, 0, 0, 1];
  const normalized = pts.map((p) => ({
    x: (p.x - mx) * scale,
    y: (p.y - my) * scale,
  }));

  return { T, invT, normalized };
}

export function solveHomography(pairs) {
  if (!Array.isArray(pairs) || pairs.length < 4) return null;

  const srcNorm = computeNormalizationTransform(pairs.map((p) => p.src));
  const dstNorm = computeNormalizationTransform(pairs.map((p) => p.dst));

  const rows = [];
  const rhs = [];

  for (let i = 0; i < pairs.length; i++) {
    const u = srcNorm.normalized[i].x;
    const v = srcNorm.normalized[i].y;
    const x = dstNorm.normalized[i].x;
    const y = dstNorm.normalized[i].y;
    const w = Math.sqrt(pairs[i].weight ?? 1);

    rows.push([u * w, v * w, 1 * w, 0, 0, 0, -x * u * w, -x * v * w]);
    rhs.push(x * w);
    rows.push([0, 0, 0, u * w, v * w, 1 * w, -y * u * w, -y * v * w]);
    rhs.push(y * w);
  }

  let h8;
  if (rows.length === 8) {
    h8 = solveLinearSystem(rows, rhs);
  } else {
    const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const Atb = new Array(8).fill(0);
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const val = rhs[r];
      for (let i = 0; i < 8; i++) {
        Atb[i] += row[i] * val;
        for (let j = 0; j < 8; j++) {
          AtA[i][j] += row[i] * row[j];
        }
      }
    }
    h8 = solveLinearSystem(AtA, Atb);
  }

  if (!h8 || h8.some((v) => !Number.isFinite(v))) return null;

  const Hnorm = [h8[0], h8[1], h8[2], h8[3], h8[4], h8[5], h8[6], h8[7], 1];
  const H = mulMat3(mulMat3(dstNorm.invT, Hnorm), srcNorm.T);

  if (!Number.isFinite(H[8]) || Math.abs(H[8]) < 1e-10) return null;
  const invScale = 1 / H[8];
  return H.map((v) => v * invScale);
}

export function applyHomography(H, x, y) {
  if (!H || H.length !== 9) return null;
  const denom = H[6] * x + H[7] * y + H[8];
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-7) return null;
  return {
    x: (H[0] * x + H[1] * y + H[2]) / denom,
    y: (H[3] * x + H[4] * y + H[5]) / denom,
  };
}

export function buildScreenCalibration(points, options = {}) {
  const validation = validateCornerQuad(points);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const inset = options.inset ?? CORNER_INSET;
  const pairs = [
    { src: points.tl, dst: { x: inset, y: inset }, weight: 1.0 },
    { src: points.tr, dst: { x: 1 - inset, y: inset }, weight: 1.0 },
    { src: points.br, dst: { x: 1 - inset, y: 1 - inset }, weight: 1.0 },
    { src: points.bl, dst: { x: inset, y: 1 - inset }, weight: 1.0 },
  ];

  const hasCenter = isValidPoint(points.center);
  if (hasCenter) {
    pairs.push({
      src: points.center,
      dst: { x: 0.5, y: 0.5 },
      weight: options.centerWeight ?? 1.4,
    });
  }

  const homography = solveHomography(pairs);
  if (!homography) {
    return { ok: false, error: 'Unable to solve projective calibration — try spreading corners wider.' };
  }

  const inverseHomography = invertMat3(homography);
  if (!inverseHomography) {
    return { ok: false, error: 'Degenerate calibration transform.' };
  }

  let sqErr = 0;
  for (const p of pairs) {
    const mapped = applyHomography(homography, p.src.x, p.src.y);
    if (!mapped) return { ok: false, error: 'Projection singularity detected.' };
    sqErr += (mapped.x - p.dst.x) ** 2 + (mapped.y - p.dst.y) ** 2;
  }
  const rmsError = Math.sqrt(sqErr / pairs.length);

  return {
    ok: true,
    calibration: {
      version: 1,
      preset: options.preset || 'custom',
      inset,
      points: {
        tl: { x: points.tl.x, y: points.tl.y },
        tr: { x: points.tr.x, y: points.tr.y },
        br: { x: points.br.x, y: points.br.y },
        bl: { x: points.bl.x, y: points.bl.y },
        ...(hasCenter ? { center: { x: points.center.x, y: points.center.y } } : {}),
      },
      hasCenter,
      homography,
      inverseHomography,
      rmsError,
      createdAt: Date.now(),
    },
  };
}

/**
 * Generates a ready-to-use projective calibration for a mobile phone propped at the
 * BOTTOM CENTER of the TV, angled slightly upward toward the viewer.
 *
 * Compensates for upward camera pitch & trapezoidal keystone:
 * - Upper TV corners sit slightly higher and narrower in camera space.
 * - Lower TV corners sit wider near the lower-middle of the camera frame.
 * - Center point biases slightly upward for comfortable relaxed-arm interaction.
 */
export function createBottomCenterTvPreset(facingMode = 'user') {
  const points = {
    tl: { x: 0.19, y: 0.14 },
    tr: { x: 0.81, y: 0.14 },
    br: { x: 0.87, y: 0.78 },
    bl: { x: 0.13, y: 0.78 },
    center: { x: 0.5, y: 0.44 },
  };
  return buildScreenCalibration(points, {
    preset: `bottom-center-tv:${facingMode}`,
  });
}

/**
 * Generates a projective calibration tuned for tilting the BACK camera upward
 * (0°..45°) with optional wide-angle FOV compensation.
 *
 * As tilt increases, the top of the interaction zone narrows (perspective keystone)
 * and shifts higher in the camera frame while the bottom widens toward the viewer.
 */
export function createBackCamTiltPreset(tiltDeg = 20, wideAngle = true) {
  const t = Math.max(0, Math.min(45, Number(tiltDeg) || 0)) / 45; // 0..1
  const fovPad = wideAngle ? 0.06 : 0.0;

  const topInset = 0.14 + fovPad + t * 0.11;
  const botInset = Math.max(0.06, 0.14 + fovPad - t * 0.05);
  const topY = Math.max(0.06, 0.18 - t * 0.09);
  const botY = Math.min(0.92, 0.76 + t * 0.11);
  const centerY = topY + (botY - topY) * (0.48 - t * 0.06);

  const points = {
    tl: { x: topInset, y: topY },
    tr: { x: 1 - topInset, y: topY },
    br: { x: 1 - botInset, y: botY },
    bl: { x: botInset, y: botY },
    center: { x: 0.5, y: centerY },
  };

  return buildScreenCalibration(points, {
    preset: `back-tilt-${Math.round(t * 45)}deg${wideAngle ? '-wide' : ''}`,
  });
}

export function getProjectedScreenQuad(calibration) {
  if (!calibration?.inverseHomography) return null;
  const corners = [
    applyHomography(calibration.inverseHomography, 0, 0),
    applyHomography(calibration.inverseHomography, 1, 0),
    applyHomography(calibration.inverseHomography, 1, 1),
    applyHomography(calibration.inverseHomography, 0, 1),
  ];
  if (corners.some((c) => !c)) return null;
  return corners;
}
