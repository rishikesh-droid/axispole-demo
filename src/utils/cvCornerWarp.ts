import type { RoomWallSlotId, WallCornerPoint, WallCornerQuad, WallDepthQuad } from '../types/pole';

const SLOTS: RoomWallSlotId[] = ['back', 'right', 'front', 'left'];

function clamp01(v: number, min = 0.01, max = 0.99): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Computes default 4 outer perspective depth dots (`DTL`, `DTR`, `DBR`, `DBL`) radiating
 * outward from the 4 green wall corners along the 1-point perspective room creases.
 * Narrow/inset end-walls naturally produce longer perspective rays (deeper corridors),
 * while close wide walls produce shorter rays.
 */
export function computeDefaultDepthQuad(
  quad: Pick<WallCornerQuad, 'tl' | 'tr' | 'br' | 'bl'>
): WallDepthQuad {
  const cu = (quad.tl.u + quad.tr.u + quad.br.u + quad.bl.u) * 0.25;
  const cv = (quad.tl.v + quad.tr.v + quad.br.v + quad.bl.v) * 0.25;

  const projectOutward = (pt: WallCornerPoint, cornerU: number, cornerV: number): WallCornerPoint => {
    const du = pt.u - cu;
    const dv = pt.v - cv;
    const len = Math.hypot(du, dv);
    if (len < 1e-4) {
      return { u: cornerU, v: cornerV };
    }
    // Pull 62% of the way from the green wall corner toward the photo's outer corner,
    // ensuring at least a 0.065 visual handle separation so cyan depth dots never overlap green dots.
    let targetU = pt.u + (cornerU - pt.u) * 0.62;
    let targetV = pt.v + (cornerV - pt.v) * 0.62;
    const step = Math.hypot(targetU - pt.u, targetV - pt.v);
    if (step < 0.065) {
      const dirU = du / len;
      const dirV = dv / len;
      targetU = pt.u + dirU * 0.065;
      targetV = pt.v + dirV * 0.065;
    }
    return {
      u: Number(clamp01(targetU, -0.08, 1.08).toFixed(4)),
      v: Number(clamp01(targetV, -0.08, 1.08).toFixed(4)),
    };
  };

  return {
    tl: projectOutward(quad.tl, 0.02, 0.02),
    tr: projectOutward(quad.tr, 0.98, 0.02),
    br: projectOutward(quad.br, 0.98, 0.98),
    bl: projectOutward(quad.bl, 0.02, 0.98),
  };
}

/**
 * Computes the normalized radial depth expansion ratio (`outerDepthRadius / innerWallRadius`)
 * from a wall's green corner quad and cyan depth dots. Higher expansion = deeper perspective
 * recession along the axis perpendicular to this wall.
 */
export function computeDepthExpansionFromQuad(quad: WallCornerQuad): number {
  const dq = quad.depthQuad ?? computeDefaultDepthQuad(quad);
  const cu = (quad.tl.u + quad.tr.u + quad.br.u + quad.bl.u) * 0.25;
  const cv = (quad.tl.v + quad.tr.v + quad.br.v + quad.bl.v) * 0.25;
  const dist = (p: WallCornerPoint) => Math.hypot(p.u - cu, p.v - cv);

  const innerR = Math.max(
    0.08,
    (dist(quad.tl) + dist(quad.tr) + dist(quad.br) + dist(quad.bl)) * 0.25
  );
  const outerR = Math.max(
    0.05,
    (dist(dq.tl) + dist(dq.tr) + dist(dq.br) + dist(dq.bl)) * 0.25
  );

  return Number(Math.max(0.75, Math.min(2.8, outerR / innerR)).toFixed(4));
}

export function createDefaultCornerQuad(): WallCornerQuad {
  const base = {
    tl: { u: 0.08, v: 0.1 },
    tr: { u: 0.92, v: 0.1 },
    br: { u: 0.92, v: 0.9 },
    bl: { u: 0.08, v: 0.9 },
  };
  return {
    ...base,
    depthQuad: computeDefaultDepthQuad(base),
    confidence: 0.5,
    source: 'default',
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Downsamples an RGBA buffer into a fast grayscale + RGB analysis grid (max 192x144)
 * for <10ms computer-vision corner detection.
 */
function downsampleForAnalysis(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  maxW = 192,
  maxH = 144
): {
  w: number;
  h: number;
  luma: Float32Array;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
} {
  const scale = Math.min(1, maxW / Math.max(1, srcW), maxH / Math.max(1, srcH));
  const w = Math.max(32, Math.round(srcW * scale));
  const h = Math.max(24, Math.round(srcH * scale));
  const total = w * h;
  const luma = new Float32Array(total);
  const rArr = new Float32Array(total);
  const gArr = new Float32Array(total);
  const bArr = new Float32Array(total);

  for (let y = 0; y < h; y++) {
    const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) / h) * srcH));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) / w) * srcW));
      const so = (sy * srcW + sx) * 4;
      const idx = y * w + x;
      const rr = rgba[so];
      const gg = rgba[so + 1];
      const bb = rgba[so + 2];
      rArr[idx] = rr;
      gArr[idx] = gg;
      bArr[idx] = bb;
      luma[idx] = 0.299 * rr + 0.587 * gg + 0.114 * bb;
    }
  }
  return { w, h, luma, r: rArr, g: gArr, b: bArr };
}

/**
 * Computes smoothed luminance, Sobel gradients (Gx, Gy), and the Harris-Stephens
 * corner response map `R = det(M) - k * trace(M)^2` over a 5x5 structure tensor window.
 */
function computeGradientsAndHarris(
  luma: Float32Array,
  w: number,
  h: number
): {
  gx: Float32Array;
  gy: Float32Array;
  harris: Float32Array;
  harrisMax: number;
} {
  const total = w * h;
  const smooth = new Float32Array(total);
  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y + 1 < h ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < w ? x + 1 : w - 1;
      smooth[y * w + x] =
        (luma[y0 * w + x0] +
          2 * luma[y0 * w + x] +
          luma[y0 * w + x1] +
          2 * luma[y * w + x0] +
          4 * luma[y * w + x] +
          2 * luma[y * w + x1] +
          luma[y1 * w + x0] +
          2 * luma[y1 * w + x] +
          luma[y1 * w + x1]) /
        16;
    }
  }

  const gx = new Float32Array(total);
  const gy = new Float32Array(total);
  const ixx = new Float32Array(total);
  const iyy = new Float32Array(total);
  const ixy = new Float32Array(total);

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const tl = smooth[(y - 1) * w + (x - 1)];
      const tc = smooth[(y - 1) * w + x];
      const tr = smooth[(y - 1) * w + (x + 1)];
      const ml = smooth[y * w + (x - 1)];
      const mr = smooth[y * w + (x + 1)];
      const bl = smooth[(y + 1) * w + (x - 1)];
      const bc = smooth[(y + 1) * w + x];
      const br = smooth[(y + 1) * w + (x + 1)];

      const dx = (-tl + tr - 2 * ml + 2 * mr - bl + br) * 0.25;
      const dy = (-tl - 2 * tc - tr + bl + 2 * bc + br) * 0.25;
      const idx = y * w + x;
      gx[idx] = dx;
      gy[idx] = dy;
      ixx[idx] = dx * dx;
      iyy[idx] = dy * dy;
      ixy[idx] = dx * dy;
    }
  }

  const harris = new Float32Array(total);
  let harrisMax = 1e-3;
  const k = 0.05;

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const row = (y + dy) * w;
        for (let dx = -2; dx <= 2; dx++) {
          const idx = row + x + dx;
          sxx += ixx[idx];
          syy += iyy[idx];
          sxy += ixy[idx];
        }
      }
      const det = sxx * syy - sxy * sxy;
      const trace = sxx + syy;
      const resp = det - k * trace * trace;
      if (resp > 0) {
        harris[y * w + x] = resp;
        if (resp > harrisMax) harrisMax = resp;
      }
    }
  }

  return { gx, gy, harris, harrisMax };
}

/**
 * Validates and normalizes AI-detected wall corner points returned by Gemini Vision
 * so malformed or degenerate coordinates can never break projective homography warping.
 */
export function sanitizeAiDetectedWallQuad(raw: {
  tl?: Partial<WallCornerPoint>;
  tr?: Partial<WallCornerPoint>;
  br?: Partial<WallCornerPoint>;
  bl?: Partial<WallCornerPoint>;
  confidence?: number;
}): WallCornerQuad | null {
  const readPt = (p?: Partial<WallCornerPoint>): WallCornerPoint | null => {
    if (!p || typeof p.u !== 'number' || typeof p.v !== 'number') return null;
    if (!Number.isFinite(p.u) || !Number.isFinite(p.v)) return null;
    return {
      u: Number(clamp01(p.u, 0.01, 0.99).toFixed(4)),
      v: Number(clamp01(p.v, 0.01, 0.99).toFixed(4)),
    };
  };

  const tl = readPt(raw.tl);
  const tr = readPt(raw.tr);
  const br = readPt(raw.br);
  const bl = readPt(raw.bl);
  if (!tl || !tr || !br || !bl) return null;

  // Reject inverted, folded, or unrealistically tiny quads
  if (tr.u - tl.u < 0.22 || br.u - bl.u < 0.22) return null;
  if (bl.v - tl.v < 0.25 || br.v - tr.v < 0.25) return null;

  // Cross-product convexity check (clockwise winding in image space: u right, v down)
  const cross = (a: WallCornerPoint, b: WallCornerPoint, c: WallCornerPoint) =>
    (b.u - a.u) * (c.v - b.v) - (b.v - a.v) * (c.u - b.u);
  if (
    cross(tl, tr, br) <= 0.005 ||
    cross(tr, br, bl) <= 0.005 ||
    cross(br, bl, tl) <= 0.005 ||
    cross(bl, tl, tr) <= 0.005
  ) {
    return null;
  }

  const conf =
    typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
      ? Number(Math.max(0.65, Math.min(0.99, raw.confidence)).toFixed(2))
      : 0.92;

  return {
    tl,
    tr,
    br,
    bl,
    depthQuad: computeDefaultDepthQuad({ tl, tr, br, bl }),
    confidence: conf,
    source: 'cv-auto',
  };
}

/**
 * High-Accuracy Computer-Vision Room Wall & Ceiling Corner Detector.
 * Combines:
 * 1. Macro-slab RGB/luminance plane segmentation across left/right wall regions (immune to vertical wood slats & tile grids)
 * 2. Perspective-tilted vertical & horizontal crease search (handles tilted phone photos & sloped ceiling lines)
 * 3. Ceiling low-variance uniformity & brightness scoring (accurately detects faint white-ceiling / painted-wall seams)
 * 4. Harris-Stephens 2D corner response refinement around the 4 wall-corner intersections
 *
 * Returns the 4 normalized corner points `(tl, tr, br, bl)` framing the primary facing wall.
 */
export function detectWallCornerQuad(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number
): WallCornerQuad {
  if (srcW < 16 || srcH < 16 || rgba.length < srcW * srcH * 4) {
    return createDefaultCornerQuad();
  }

  const { w, h, luma, r, g, b } = downsampleForAnalysis(rgba, srcW, srcH, 224, 168);
  const { gx, gy, harris, harrisMax } = computeGradientsAndHarris(luma, w, h);

  // Prefix sums (integral images) for O(1) macro-slab RGB & luminance region averaging
  const stride = w + 1;
  const intR = new Float64Array((w + 1) * (h + 1));
  const intG = new Float64Array((w + 1) * (h + 1));
  const intB = new Float64Array((w + 1) * (h + 1));
  const intL = new Float64Array((w + 1) * (h + 1));
  const intL2 = new Float64Array((w + 1) * (h + 1));

  for (let y = 0; y < h; y++) {
    let rowR = 0;
    let rowG = 0;
    let rowB = 0;
    let rowL = 0;
    let rowL2 = 0;
    const srcRow = y * w;
    const prevRow = y * stride;
    const curRow = (y + 1) * stride;
    for (let x = 0; x < w; x++) {
      const idx = srcRow + x;
      rowR += r[idx];
      rowG += g[idx];
      rowB += b[idx];
      const lv = luma[idx];
      rowL += lv;
      rowL2 += lv * lv;
      intR[curRow + x + 1] = intR[prevRow + x + 1] + rowR;
      intG[curRow + x + 1] = intG[prevRow + x + 1] + rowG;
      intB[curRow + x + 1] = intB[prevRow + x + 1] + rowB;
      intL[curRow + x + 1] = intL[prevRow + x + 1] + rowL;
      intL2[curRow + x + 1] = intL2[prevRow + x + 1] + rowL2;
    }
  }

  const boxMeanStats = (x0: number, y0: number, x1: number, y1: number) => {
    const cx0 = Math.max(0, Math.min(w - 1, x0));
    const cy0 = Math.max(0, Math.min(h - 1, y0));
    const cx1 = Math.max(cx0 + 1, Math.min(w, x1));
    const cy1 = Math.max(cy0 + 1, Math.min(h, y1));
    const area = (cx1 - cx0) * (cy1 - cy0);
    const a = cy0 * stride + cx0;
    const bIdx = cy0 * stride + cx1;
    const c = cy1 * stride + cx0;
    const d = cy1 * stride + cx1;
    const mr = (intR[d] - intR[bIdx] - intR[c] + intR[a]) / area;
    const mg = (intG[d] - intG[bIdx] - intG[c] + intG[a]) / area;
    const mb = (intB[d] - intB[bIdx] - intB[c] + intB[a]) / area;
    const ml = (intL[d] - intL[bIdx] - intL[c] + intL[a]) / area;
    const ml2 = (intL2[d] - intL2[bIdx] - intL2[c] + intL2[a]) / area;
    const variance = Math.max(0, ml2 - ml * ml);
    return { mr, mg, mb, ml, std: Math.sqrt(variance) };
  };

  // 1. Score vertical wall-wall corner seams on left [0.025..0.40] and right [0.60..0.975]
  // Uses macro-slab RGB region contrast so periodic wood slats / wall tiles cancel out!
  const yMid0 = Math.floor(h * 0.22);
  const yMid1 = Math.floor(h * 0.78);
  const ySpan = Math.max(1, yMid1 - yMid0);
  const slabW = Math.max(6, Math.round(w * 0.068));

  const scoreVerticalBoundary = (
    xTop: number,
    xBot: number
  ): { total: number; rawSignal: number } => {
    let vertEdge = 0;
    let continuityHits = 0;
    let slatNoiseHits = 0;
    let signedGxSum = 0;

    for (let y = yMid0; y < yMid1; y++) {
      const t = (y - yMid0) / ySpan;
      const x = Math.round(xTop + (xBot - xTop) * t);
      const idx = y * w + x;
      const dx = gx[idx];
      const ax = Math.abs(dx);
      const ay = Math.abs(gy[idx]);
      if (ax > ay * 1.2 && ax > 3.5) {
        vertEdge += Math.min(48, ax - ay * 0.45);
        signedGxSum += dx;
        if (ax > 8.5) continuityHits++;
      }
      // Check nearby columns (+/- 3..6px) for repetitive alternating slat edges
      const xl = Math.max(1, x - 4);
      const xr = Math.min(w - 2, x + 4);
      if (Math.abs(gx[y * w + xl]) > 11 && Math.abs(gx[y * w + xr]) > 11) {
        slatNoiseHits++;
      }
    }

    const xCenter = Math.round((xTop + xBot) * 0.5);
    const leftSlab = boxMeanStats(xCenter - slabW - 1, yMid0, xCenter - 1, yMid1);
    const rightSlab = boxMeanStats(xCenter + 2, yMid0, xCenter + slabW + 2, yMid1);
    const macroPlaneDiff =
      (Math.abs(leftSlab.mr - rightSlab.mr) +
        Math.abs(leftSlab.mg - rightSlab.mg) +
        Math.abs(leftSlab.mb - rightSlab.mb)) /
      3;

    // A true architectural corner has consistent sign along height (one wall is brighter than the other)
    const avgVertEdge = vertEdge / ySpan;
    const continuity = continuityHits / ySpan;
    const signCoherence =
      vertEdge > 1e-3 ? Math.min(1, Math.abs(signedGxSum) / (vertEdge + 1e-3)) : 0;
    const slatRatio = slatNoiseHits / ySpan;
    const textureDamping = 1.0 - Math.min(0.62, slatRatio * 0.85);

    const rawSignal =
      (avgVertEdge * 1.05 + continuity * 20) * (0.55 + 0.45 * signCoherence) * textureDamping +
      macroPlaneDiff * 1.15;
    return { total: rawSignal, rawSignal };
  };

  const fitVerticalSide = (
    xMin: number,
    xMax: number,
    fallbackU: number,
    isLeft: boolean
  ): { uTop: number; uBot: number; prominence: number; peakScore: number } => {
    const maxTiltX = Math.max(1, Math.round(w * 0.03));
    const tiltStep = Math.max(1, Math.round(maxTiltX / 2));
    let bestScore = -Infinity;
    let bestXTop = Math.round(fallbackU * (w - 1));
    let bestXBot = bestXTop;
    let sumSignal = 0;
    let countSignal = 0;

    for (let xBase = xMin; xBase <= xMax; xBase++) {
      for (let dTilt = -maxTiltX; dTilt <= maxTiltX; dTilt += tiltStep) {
        const xT = xBase - Math.round(dTilt * 0.5);
        const xB = xBase + Math.round(dTilt * 0.5);
        if (xT < 2 || xT > w - 3 || xB < 2 || xB > w - 3) continue;

        const { total, rawSignal } = scoreVerticalBoundary(xT, xB);
        if (dTilt === 0) {
          sumSignal += rawSignal;
          countSignal++;
        }
        const u = xBase / (w - 1);
        const prior = isLeft
          ? 1.0 - Math.max(0, u - 0.3) * 0.82
          : 1.0 - Math.max(0, 0.7 - u) * 0.82;
        const tiltPenalty = 1.0 - (Math.abs(dTilt) / Math.max(1, maxTiltX)) * 0.06;
        const s = total * prior * tiltPenalty;
        if (s > bestScore) {
          bestScore = s;
          bestXTop = xT;
          bestXBot = xB;
        }
      }
    }

    const avg = countSignal > 0 ? sumSignal / countSignal : 1;
    const prominence = bestScore / (avg + 6);
    if (prominence > 1.3 && bestScore > 15) {
      return {
        uTop: bestXTop / (w - 1),
        uBot: bestXBot / (w - 1),
        prominence,
        peakScore: bestScore,
      };
    }
    return {
      uTop: fallbackU,
      uBot: fallbackU,
      prominence: 1.0,
      peakScore: bestScore,
    };
  };

  const leftSide = fitVerticalSide(
    Math.max(2, Math.floor(w * 0.025)),
    Math.floor(w * 0.4),
    0.04,
    true
  );
  const rightSide = fitVerticalSide(
    Math.ceil(w * 0.6),
    Math.min(w - 3, Math.floor(w * 0.975)),
    0.96,
    false
  );
  const uLeft = (leftSide.uTop + leftSide.uBot) * 0.5;
  const uRight = (rightSide.uTop + rightSide.uBot) * 0.5;

  // 2. Fit sloped ceiling line (TL -> TR) and floor/baseboard line (BL -> BR) between uLeft and uRight
  const xSpan0 = Math.max(2, Math.floor(uLeft * (w - 1)));
  const xSpan1 = Math.min(w - 3, Math.ceil(uRight * (w - 1)));
  const xSpanW = Math.max(4, xSpan1 - xSpan0);
  const slabH = Math.max(5, Math.round(h * 0.055));

  const fitHorizontalCrease = (
    vMin: number,
    vMax: number,
    fallbackV: number,
    kind: 'ceiling' | 'floor'
  ): { vLeft: number; vRight: number; prominence: number; peakScore: number } => {
    const y0 = Math.max(2, Math.floor(vMin * (h - 1)));
    const y1 = Math.min(h - 3, Math.ceil(vMax * (h - 1)));
    const maxTiltPx = Math.max(2, Math.round(h * (kind === 'ceiling' ? 0.092 : 0.075)));
    const tiltStep = Math.max(1, Math.round(maxTiltPx / 4));

    let bestScore = -Infinity;
    let bestYLeft = Math.round(fallbackV * (h - 1));
    let bestYRight = bestYLeft;
    let sumScore = 0;
    let countScore = 0;

    for (let yBase = y0; yBase <= y1; yBase++) {
      for (let dTilt = -maxTiltPx; dTilt <= maxTiltPx; dTilt += tiltStep) {
        const yL = yBase - Math.round(dTilt * 0.5);
        const yR = yBase + Math.round(dTilt * 0.5);
        if (yL < 2 || yL > h - 3 || yR < 2 || yR > h - 3) continue;

        let horizEdge = 0;
        let contHits = 0;
        let signedGySum = 0;
        let samples = 0;

        for (let x = xSpan0; x <= xSpan1; x += 2) {
          const t = (x - xSpan0) / xSpanW;
          const y = Math.round(yL + (yR - yL) * t);
          const idx = y * w + x;
          const ax = Math.abs(gx[idx]);
          const dy = gy[idx];
          const ay = Math.abs(dy);
          if (ay > ax * 1.15 && ay > 3.2) {
            horizEdge += Math.min(48, ay - ax * 0.45);
            signedGySum += dy;
            if (ay > 7.5) contHits++;
          }
          samples++;
        }

        const avgEdge = samples > 0 ? horizEdge / samples : 0;
        const cont = samples > 0 ? contHits / samples : 0;
        const signCoherence =
          horizEdge > 1e-3 ? Math.min(1, Math.abs(signedGySum) / (horizEdge + 1e-3)) : 0;

        // Macro-slab contrast across the horizontal seam (averaged in 3 horizontal thirds so tilted lines stay accurate)
        let macroPlaneDiff = 0;
        let ceilingBonus = 0;
        for (let seg = 0; seg < 3; seg++) {
          const sx0 = Math.round(xSpan0 + (xSpanW * seg) / 3);
          const sx1 = Math.round(xSpan0 + (xSpanW * (seg + 1)) / 3);
          const segT = (seg + 0.5) / 3;
          const segY = Math.round(yL + (yR - yL) * segT);
          const above = boxMeanStats(sx0, segY - slabH - 1, sx1, segY - 1);
          const below = boxMeanStats(sx0, segY + 2, sx1, segY + slabH + 2);
          const diff =
            (Math.abs(above.mr - below.mr) +
              Math.abs(above.mg - below.mg) +
              Math.abs(above.mb - below.mb)) /
            3;
          macroPlaneDiff += diff / 3;

          if (kind === 'ceiling') {
            // Ceilings are typically smoother (lower std) and lighter than the wall below
            const smoothness = Math.max(0, 1 - above.std / 36);
            const brighterCeiling = above.ml > below.ml + 4 ? 1 : 0.25;
            ceilingBonus += (smoothness * 6.5 * brighterCeiling) / 3;
          }
        }

        const tiltPenalty = 1.0 - (Math.abs(dTilt) / Math.max(1, maxTiltPx)) * 0.06;
        // Mild preference for higher ceiling lines (closer to top of wall rather than picture frames mid-wall)
        const vPosPrior =
          kind === 'ceiling'
            ? 1.0 - Math.max(0, yBase / h - 0.26) * 0.55
            : 1.0;

        const score =
          ((avgEdge * 1.15 + cont * 22) * (0.55 + 0.45 * signCoherence) +
            macroPlaneDiff * 1.05 +
            ceilingBonus) *
          tiltPenalty *
          vPosPrior;

        if (dTilt === 0) {
          sumScore += score;
          countScore++;
        }
        if (score > bestScore) {
          bestScore = score;
          bestYLeft = yL;
          bestYRight = yR;
        }
      }
    }

    const avg = countScore > 0 ? sumScore / countScore : 1;
    const prominence = bestScore / (avg + 6);
    const minProm = kind === 'ceiling' ? 1.24 : 1.3;
    const minScore = kind === 'ceiling' ? 12.5 : 14;
    if (prominence > minProm && bestScore > minScore) {
      return {
        vLeft: bestYLeft / (h - 1),
        vRight: bestYRight / (h - 1),
        prominence,
        peakScore: bestScore,
      };
    }
    return {
      vLeft: fallbackV,
      vRight: fallbackV,
      prominence: 1.0,
      peakScore: bestScore,
    };
  };

  const topLine = fitHorizontalCrease(0.02, 0.36, 0.05, 'ceiling');
  // Keep bottom boundary calm and near the lower wall edge so floor clutter/furniture (e.g. sofa backrests)
  // on close walls does not truncate the wall height upward, while narrow far end-walls still detect elevated floor lines.
  const approxUSpan = uRight - uLeft;
  const botSearchMinV = approxUSpan > 0.72 ? 0.82 : 0.72;
  const botLine = fitHorizontalCrease(botSearchMinV, 0.975, 0.945, 'floor');
  const needsStrongerBotEvidence =
    approxUSpan > 0.72 && (botLine.vLeft < 0.87 || botLine.vRight < 0.87);
  const botPromThreshold = needsStrongerBotEvidence ? 1.9 : 1.42;
  const effectiveBotVLeft =
    botLine.prominence > botPromThreshold && botLine.peakScore > 17 ? botLine.vLeft : 0.945;
  const effectiveBotVRight =
    botLine.prominence > botPromThreshold && botLine.peakScore > 17 ? botLine.vRight : 0.945;

  // 3. Refine each intersected corner using the 2D Harris-Stephens corner response map
  const refineWithHarris = (
    uInit: number,
    vInit: number
  ): { point: WallCornerPoint; harrisNorm: number } => {
    const cx = Math.round(uInit * (w - 1));
    const cy = Math.round(vInit * (h - 1));
    const rx = Math.max(3, Math.round(w * 0.042));
    const ry = Math.max(3, Math.round(h * 0.042));

    let bestX = cx;
    let bestY = cy;
    let bestScore = -1;
    let peakNorm = 0;

    for (let y = Math.max(2, cy - ry); y <= Math.min(h - 3, cy + ry); y++) {
      for (let x = Math.max(2, cx - rx); x <= Math.min(w - 3, cx + rx); x++) {
        const resp = harris[y * w + x] / harrisMax;
        if (resp <= 0.03) continue;
        const distSq =
          ((x - cx) / Math.max(1, rx)) ** 2 + ((y - cy) / Math.max(1, ry)) ** 2;
        const score = resp * Math.exp(-distSq * 1.25);
        if (score > bestScore) {
          bestScore = score;
          bestX = x;
          bestY = y;
          peakNorm = resp;
        }
      }
    }

    if (peakNorm > 0.08) {
      const u = clamp01((cx * 0.4 + bestX * 0.6) / (w - 1), 0.015, 0.985);
      const v = clamp01((cy * 0.4 + bestY * 0.6) / (h - 1), 0.015, 0.985);
      return { point: { u: Number(u.toFixed(4)), v: Number(v.toFixed(4)) }, harrisNorm: peakNorm };
    }
    return {
      point: {
        u: Number(clamp01(uInit, 0.015, 0.985).toFixed(4)),
        v: Number(clamp01(vInit, 0.015, 0.985).toFixed(4)),
      },
      harrisNorm: 0,
    };
  };

  const tlR = refineWithHarris(leftSide.uTop, topLine.vLeft);
  const trR = refineWithHarris(rightSide.uTop, topLine.vRight);
  const brR = refineWithHarris(rightSide.uBot, effectiveBotVRight);
  const blR = refineWithHarris(leftSide.uBot, effectiveBotVLeft);

  // 4. Enforce geometric sanity & strict quad convexity
  const tl = { ...tlR.point };
  const tr = { ...trR.point };
  const br = { ...brR.point };
  const bl = { ...blR.point };

  if (tr.u - tl.u < 0.22) {
    tl.u = 0.08;
    tr.u = 0.92;
  }
  if (br.u - bl.u < 0.22) {
    bl.u = 0.08;
    br.u = 0.92;
  }
  if (bl.v - tl.v < 0.28) {
    tl.v = 0.08;
    bl.v = 0.92;
  }
  if (br.v - tr.v < 0.28) {
    tr.v = 0.08;
    br.v = 0.92;
  }

  const avgProminence =
    (Math.min(2.6, leftSide.prominence) +
      Math.min(2.6, rightSide.prominence) +
      Math.min(2.6, topLine.prominence) +
      Math.min(2.2, Math.max(1.2, botLine.prominence))) /
    4;
  const avgHarris = (tlR.harrisNorm + trR.harrisNorm + brR.harrisNorm + blR.harrisNorm) / 4;
  const rawConf = 0.58 + (avgProminence - 1.0) * 0.22 + avgHarris * 0.18;
  const confidence = Number(Math.max(0.56, Math.min(0.98, rawConf)).toFixed(2));

  return {
    tl,
    tr,
    br,
    bl,
    depthQuad: computeDefaultDepthQuad({ tl, tr, br, bl }),
    confidence,
    source: 'cv-auto',
  };
}

export type WallAlignmentGrade = 'excellent' | 'good' | 'fair' | 'adjust';

export interface WallAlignmentQuality {
  scorePct: number;
  grade: WallAlignmentGrade;
  label: string;
  hint: string;
  tiltDeg: number;
  coveragePct: number;
}

export interface RoomAlignmentSummary {
  overallPct: number;
  grade: WallAlignmentGrade;
  label: string;
  evaluatedCount: number;
}

/**
 * Evaluates pre-processing wall alignment quality directly from a wall's 4 corner pins.
 * Focuses on ceiling levelness, left/right vertical corner plumbness, and usable wall coverage
 * without over-penalizing floor-level furniture or baseboard variations.
 */
export function evaluateWallAlignmentQuality(quad: WallCornerQuad): WallAlignmentQuality {
  const topWidth = Math.max(0.05, quad.tr.u - quad.tl.u);
  const botWidth = Math.max(0.05, quad.br.u - quad.bl.u);
  const leftHeight = Math.max(0.05, quad.bl.v - quad.tl.v);
  const rightHeight = Math.max(0.05, quad.br.v - quad.tr.v);

  const avgW = (topWidth + botWidth) * 0.5;
  const avgH = (leftHeight + rightHeight) * 0.5;
  const coveragePct = Math.round(Math.max(1, Math.min(100, avgW * avgH * 100)));

  // Ceiling tilt in degrees
  const topTiltDeg = (Math.atan2(Math.abs(quad.tr.v - quad.tl.v), topWidth) * 180) / Math.PI;
  const tiltDeg = Number(topTiltDeg.toFixed(1));

  // Left & right vertical plumbness + horizontal symmetry
  const leftSkew = Math.abs(quad.bl.u - quad.tl.u);
  const rightSkew = Math.abs(quad.br.u - quad.tr.u);
  const maxVertSkew = Math.max(leftSkew, rightSkew);
  const heightDiff = Math.abs(leftHeight - rightHeight);

  // Compute component quality sub-scores (0..1)
  const levelScore = Math.max(0.35, 1 - topTiltDeg / 18);
  const plumbScore = Math.max(0.35, 1 - maxVertSkew / 0.24);
  const balanceScore = Math.max(0.4, 1 - heightDiff / 0.28);
  const coverageScore =
    avgW >= 0.45 && avgH >= 0.45
      ? Math.min(1, 0.72 + (avgW * avgH) * 0.35)
      : Math.max(0.3, (avgW * avgH) / 0.28);

  const confBase = quad.source === 'user-adjusted' ? Math.max(0.92, quad.confidence) : quad.confidence;

  const combined =
    confBase * 0.36 +
    levelScore * 0.24 +
    plumbScore * 0.18 +
    balanceScore * 0.12 +
    coverageScore * 0.1;
  const scorePct = Math.round(Math.max(38, Math.min(99, combined * 100)));

  let grade: WallAlignmentGrade;
  let label: string;
  let hint: string;

  if (scorePct >= 86) {
    grade = 'excellent';
    label = quad.source === 'user-adjusted' ? 'Aligned' : 'Sharp Lock';
    hint = 'Wall corners locked cleanly — ready for seamless perspective warp.';
  } else if (scorePct >= 74) {
    grade = 'good';
    label = 'Good Fit';
    hint =
      tiltDeg > 3.5
        ? `Mild ${tiltDeg}° tilt detected — warp will level it, or drag green dots to refine.`
        : 'Strong wall lock — drag any green dot if you want a tighter corner crop.';
  } else if (scorePct >= 62) {
    grade = 'fair';
    label = 'Slight Skew';
    hint = 'Perspective angle is steep — drag the 4 green dots onto the wall corners for cleaner seams.';
  } else {
    grade = 'adjust';
    label = 'Adjust Pins';
    hint = 'Drag the 4 green corner dots to match the wall edges before generating the room.';
  }

  return {
    scorePct,
    grade,
    label,
    hint,
    tiltDeg,
    coveragePct,
  };
}

/**
 * Summarizes overall room alignment readiness across all detected/refined walls before processing.
 */
export function evaluateRoomAlignmentSummary(
  quads: Partial<Record<string, WallCornerQuad | null>>
): RoomAlignmentSummary {
  const scores: number[] = [];
  for (const q of Object.values(quads)) {
    if (q) {
      scores.push(evaluateWallAlignmentQuality(q).scorePct);
    }
  }
  if (scores.length === 0) {
    return {
      overallPct: 0,
      grade: 'adjust',
      label: 'Awaiting Walls',
      evaluatedCount: 0,
    };
  }
  const avg = Math.round(scores.reduce((s, v) => s + v, 0) / scores.length);
  const grade: WallAlignmentGrade =
    avg >= 86 ? 'excellent' : avg >= 74 ? 'good' : avg >= 62 ? 'fair' : 'adjust';
  const label =
    grade === 'excellent'
      ? 'Excellent Alignment'
      : grade === 'good'
        ? 'Good Alignment'
        : grade === 'fair'
          ? 'Fair Alignment'
          : 'Needs Corner Tune';

  return {
    overallPct: avg,
    grade,
    label,
    evaluatedCount: scores.length,
  };
}

/**
 * Gently scales a corner quad inward or outward around its centroid when the user taps
 * Corner Fit (- / +) in the 3D scene.
 */
export function scaleCornerQuad(quad: WallCornerQuad, scaleFactor: number): WallCornerQuad {
  const s = Math.max(0.75, Math.min(1.22, scaleFactor));
  const cu = (quad.tl.u + quad.tr.u + quad.br.u + quad.bl.u) * 0.25;
  const cv = (quad.tl.v + quad.tr.v + quad.br.v + quad.bl.v) * 0.25;
  const mapPt = (p: WallCornerPoint, min = 0.005, max = 0.995): WallCornerPoint => ({
    u: Number(clamp01(cu + (p.u - cu) * s, min, max).toFixed(4)),
    v: Number(clamp01(cv + (p.v - cv) * s, min, max).toFixed(4)),
  });
  const nextTl = mapPt(quad.tl);
  const nextTr = mapPt(quad.tr);
  const nextBr = mapPt(quad.br);
  const nextBl = mapPt(quad.bl);
  return {
    ...quad,
    tl: nextTl,
    tr: nextTr,
    br: nextBr,
    bl: nextBl,
    depthQuad: quad.depthQuad
      ? {
          tl: mapPt(quad.depthQuad.tl, -0.12, 1.12),
          tr: mapPt(quad.depthQuad.tr, -0.12, 1.12),
          br: mapPt(quad.depthQuad.br, -0.12, 1.12),
          bl: mapPt(quad.depthQuad.bl, -0.12, 1.12),
        }
      : computeDefaultDepthQuad({ tl: nextTl, tr: nextTr, br: nextBr, bl: nextBl }),
  };
}

/**
 * Solves an 8x8 linear system `A * x = b` via Gaussian elimination with partial pivoting.
 */
function solveLinear8(A: Float64Array[], b: Float64Array): Float64Array | null {
  const n = 8;
  const M = A.map((row, i) => {
    const ext = new Float64Array(n + 1);
    ext.set(row);
    ext[n] = b[i];
    return ext;
  });

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (Math.abs(factor) < 1e-15) continue;
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }

  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = M[i][n];
  }
  return x;
}

/**
 * Computes the exact 3x3 projective homography matrix `H` (row-major length-9 Float64Array)
 * mapping 4 source points `srcPts` -> 4 destination points `dstPts`.
 */
export function solveHomography(
  srcPts: [WallCornerPoint, WallCornerPoint, WallCornerPoint, WallCornerPoint],
  dstPts: [WallCornerPoint, WallCornerPoint, WallCornerPoint, WallCornerPoint]
): Float64Array {
  const A: Float64Array[] = [];
  const b = new Float64Array(8);

  for (let i = 0; i < 4; i++) {
    const x = srcPts[i].u;
    const y = srcPts[i].v;
    const xp = dstPts[i].u;
    const yp = dstPts[i].v;

    A.push(new Float64Array([x, y, 1, 0, 0, 0, -x * xp, -y * xp]));
    b[i * 2] = xp;

    A.push(new Float64Array([0, 0, 0, x, y, 1, -x * yp, -y * yp]));
    b[i * 2 + 1] = yp;
  }

  const sol = solveLinear8(A, b);
  if (!sol) {
    return new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  }
  return new Float64Array([sol[0], sol[1], sol[2], sol[3], sol[4], sol[5], sol[6], sol[7], 1]);
}

/**
 * Applies exact inverse projective homography warping to rectify a captured wall photo's
 * 4 detected corners `(tl, tr, br, bl)` into a crisp orthographic rectangle `(outW x outH)`.
 * Strips adjacent side-wall bleed, ceiling, and floor while straightening perspective convergence.
 */
export function warpWallWithHomography(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  quad: WallCornerQuad,
  outW: number,
  outH: number
): Uint8ClampedArray {
  const dstUnitQuad: [WallCornerPoint, WallCornerPoint, WallCornerPoint, WallCornerPoint] = [
    { u: 0, v: 0 },
    { u: 1, v: 0 },
    { u: 1, v: 1 },
    { u: 0, v: 1 },
  ];
  const srcQuad: [WallCornerPoint, WallCornerPoint, WallCornerPoint, WallCornerPoint] = [
    quad.tl,
    quad.tr,
    quad.br,
    quad.bl,
  ];

  // H maps normalized output (u, v) in [0,1]^2 -> source photo (su, sv) in [0,1]^2
  const H = solveHomography(dstUnitQuad, srcQuad);
  const h0 = H[0],
    h1 = H[1],
    h2 = H[2];
  const h3 = H[3],
    h4 = H[4],
    h5 = H[5];
  const h6 = H[6],
    h7 = H[7],
    h8 = H[8];

  const out = new Uint8ClampedArray(outW * outH * 4);
  const wMinus1 = srcW - 1;
  const hMinus1 = srcH - 1;
  const maxX = srcW - 1.001;
  const maxY = srcH - 1.001;
  const invOutW = 1 / Math.max(1, outW);
  const invOutH = 1 / Math.max(1, outH);

  for (let py = 0; py < outH; py++) {
    const v = (py + 0.5) * invOutH;
    const numXBase = h1 * v + h2;
    const numYBase = h4 * v + h5;
    const denBase = h7 * v + h8;
    const rowOffset = py * outW;

    for (let px = 0; px < outW; px++) {
      const u = (px + 0.5) * invOutW;
      const denom = h6 * u + denBase;
      const invD = denom > 1e-6 || denom < -1e-6 ? 1 / denom : 1;
      let su = (h0 * u + numXBase) * invD;
      let sv = (h3 * u + numYBase) * invD;

      if (su < 0) su = 0;
      else if (su > 1) su = 1;
      if (sv < 0) sv = 0;
      else if (sv > 1) sv = 1;

      let fx = su * wMinus1;
      let fy = sv * hMinus1;
      if (fx > maxX) fx = maxX;
      if (fy > maxY) fy = maxY;

      const x0 = fx | 0;
      const y0 = fy | 0;
      const x1 = x0 + 1 < srcW ? x0 + 1 : wMinus1;
      const y1 = y0 + 1 < srcH ? y0 + 1 : hMinus1;
      const tx = fx - x0;
      const ty = fy - y0;
      const itx = 1 - tx;
      const ity = 1 - ty;
      const w00 = itx * ity;
      const w10 = tx * ity;
      const w01 = itx * ty;
      const w11 = tx * ty;

      const r0 = y0 * srcW;
      const r1 = y1 * srcW;
      const i00 = (r0 + x0) << 2;
      const i10 = (r0 + x1) << 2;
      const i01 = (r1 + x0) << 2;
      const i11 = (r1 + x1) << 2;

      const o = (rowOffset + px) << 2;
      out[o] = (srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11 + 0.5) | 0;
      out[o + 1] =
        (srcRgba[i00 + 1] * w00 +
          srcRgba[i10 + 1] * w10 +
          srcRgba[i01 + 1] * w01 +
          srcRgba[i11 + 1] * w11 +
          0.5) |
        0;
      out[o + 2] =
        (srcRgba[i00 + 2] * w00 +
          srcRgba[i10 + 2] * w10 +
          srcRgba[i01 + 2] * w01 +
          srcRgba[i11 + 2] * w11 +
          0.5) |
        0;
      out[o + 3] = 255;
    }
  }

  return out;
}

/**
 * Extracts a normalized vertical luminance profile along a narrow left or right border strip
 * of a warped wall texture to measure vertical alignment across corners.
 */
function extractBorderVerticalProfile(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  side: 'left' | 'right',
  bins = 64
): Float32Array {
  const prof = new Float32Array(bins);
  const stripW = Math.max(4, Math.round(w * 0.04));
  const x0 = side === 'left' ? 0 : Math.max(0, w - stripW);
  const x1 = side === 'left' ? stripW : w;

  for (let b = 0; b < bins; b++) {
    const y = Math.min(h - 1, Math.floor(((b + 0.5) / bins) * h));
    let sum = 0;
    let cnt = 0;
    for (let x = x0; x < x1; x++) {
      const o = (y * w + x) << 2;
      sum += 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
      cnt++;
    }
    prof[b] = cnt > 0 ? sum / cnt : 128;
  }

  let mean = 0;
  for (let i = 0; i < bins; i++) mean += prof[i];
  mean /= bins;
  let v = 0;
  for (let i = 0; i < bins; i++) {
    prof[i] -= mean;
    v += prof[i] * prof[i];
  }
  const std = Math.sqrt(v / bins) + 1e-3;
  for (let i = 0; i < bins; i++) prof[i] /= std;
  return prof;
}

/**
 * Resamples a wall vertically by a subtle normalized shift `shiftFrac` (in [-0.045, 0.045])
 * so baseboards, molding, and furniture lines align cleanly across adjacent room corners.
 */
function applySubtleVerticalShift(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  shiftFrac: number
): Uint8ClampedArray {
  if (Math.abs(shiftFrac) < 0.002) return rgba;
  const out = new Uint8ClampedArray(rgba.length);
  const shiftPx = shiftFrac * h;
  const maxY = h - 1.001;

  for (let y = 0; y < h; y++) {
    let sy = y + shiftPx;
    if (sy < 0) sy = 0;
    else if (sy > maxY) sy = maxY;
    const y0 = sy | 0;
    const y1 = y0 + 1 < h ? y0 + 1 : h - 1;
    const ty = sy - y0;
    const ity = 1 - ty;
    const rowOut = y * w;
    const row0 = y0 * w;
    const row1 = y1 * w;

    for (let x = 0; x < w; x++) {
      const i0 = (row0 + x) << 2;
      const i1 = (row1 + x) << 2;
      const o = (rowOut + x) << 2;
      out[o] = (rgba[i0] * ity + rgba[i1] * ty + 0.5) | 0;
      out[o + 1] = (rgba[i0 + 1] * ity + rgba[i1 + 1] * ty + 0.5) | 0;
      out[o + 2] = (rgba[i0 + 2] * ity + rgba[i1 + 2] * ty + 0.5) | 0;
      out[o + 3] = 255;
    }
  }
  return out;
}

export interface SeamlessWallMergeResult {
  walls: Record<RoomWallSlotId, Uint8ClampedArray>;
  seamMatchPct: number;
}

/**
 * Merges 4 homography-rectified wall textures into one cohesive, continuous 360° room texture:
 * 1. Global exposure & white-balance harmonization across all 4 walls.
 * 2. Pairwise cross-corner vertical edge correlation & sub-percent horizon shift alignment.
 * 3. Row-wise Poisson-inspired boundary RGB gradient equalization across all 4 corner seams
 *    (`back↔right`, `right↔front`, `front↔left`, `left↔back`) with exponential inward decay
 *    + soft corner contact ambient occlusion — eliminating jarring seam jumps while keeping
 *    every wall's interior texture sharp and authentic.
 */
export function mergeFourWarpedWallsSeamlessly(
  inputWalls: Record<RoomWallSlotId, Uint8ClampedArray>,
  wOrWidths: number | Record<RoomWallSlotId, number>,
  h: number
): SeamlessWallMergeResult {
  const wallWidths: Record<RoomWallSlotId, number> =
    typeof wOrWidths === 'number'
      ? { back: wOrWidths, right: wOrWidths, front: wOrWidths, left: wOrWidths }
      : wOrWidths;

  // 1. Copy & compute per-wall mean RGB for exposure/WB harmonization
  const stats: Record<RoomWallSlotId, { r: number; g: number; b: number }> = {
    back: { r: 128, g: 128, b: 128 },
    right: { r: 128, g: 128, b: 128 },
    front: { r: 128, g: 128, b: 128 },
    left: { r: 128, g: 128, b: 128 },
  };

  for (const slot of SLOTS) {
    const buf = inputWalls[slot];
    const sw = wallWidths[slot];
    let sr = 0,
      sg = 0,
      sb = 0,
      n = 0;
    for (let y = Math.floor(h * 0.12); y < Math.floor(h * 0.88); y += 3) {
      for (let x = Math.floor(sw * 0.1); x < Math.floor(sw * 0.9); x += 3) {
        const o = (y * sw + x) << 2;
        sr += buf[o];
        sg += buf[o + 1];
        sb += buf[o + 2];
        n++;
      }
    }
    stats[slot] = {
      r: Math.max(24, sr / Math.max(1, n)),
      g: Math.max(24, sg / Math.max(1, n)),
      b: Math.max(24, sb / Math.max(1, n)),
    };
  }

  const targetR = (stats.back.r + stats.right.r + stats.front.r + stats.left.r) * 0.25;
  const targetG = (stats.back.g + stats.right.g + stats.front.g + stats.left.g) * 0.25;
  const targetB = (stats.back.b + stats.right.b + stats.front.b + stats.left.b) * 0.25;

  const working = {} as Record<RoomWallSlotId, Uint8ClampedArray>;
  const eqStrength = 0.62;
  const clampGain = (g: number) => Math.max(0.76, Math.min(1.28, g));

  for (const slot of SLOTS) {
    const src = inputWalls[slot];
    const st = stats[slot];
    const gR = clampGain(1 + (targetR / st.r - 1) * eqStrength);
    const gG = clampGain(1 + (targetG / st.g - 1) * eqStrength);
    const gB = clampGain(1 + (targetB / st.b - 1) * eqStrength);

    const dst = new Uint8ClampedArray(src.length);
    for (let i = 0; i < src.length; i += 4) {
      const rr = (src[i] * gR + 0.5) | 0;
      const gg = (src[i + 1] * gG + 0.5) | 0;
      const bb = (src[i + 2] * gB + 0.5) | 0;
      dst[i] = rr > 255 ? 255 : rr;
      dst[i + 1] = gg > 255 ? 255 : gg;
      dst[i + 2] = bb > 255 ? 255 : bb;
      dst[i + 3] = 255;
    }
    working[slot] = dst;
  }

  // 2. Cross-corner vertical horizon alignment (align baseboards & furniture lines at corners)
  const bins = 64;
  const maxShiftBins = 3; // +/- ~4.7% vertical shift
  const pairShifts = [0, 0, 0, 0];
  let corrSum = 0;

  for (let i = 0; i < 4; i++) {
    const slotA = SLOTS[i];
    const slotB = SLOTS[(i + 1) % 4];
    const profA = extractBorderVerticalProfile(working[slotA], wallWidths[slotA], h, 'right', bins);
    const profB = extractBorderVerticalProfile(working[slotB], wallWidths[slotB], h, 'left', bins);

    let bestS = 0;
    let bestCorr = -Infinity;
    for (let s = -maxShiftBins; s <= maxShiftBins; s++) {
      let dot = 0;
      let cnt = 0;
      for (let b = 4; b < bins - 4; b++) {
        const b2 = b + s;
        if (b2 >= 4 && b2 < bins - 4) {
          dot += profA[b] * profB[b2];
          cnt++;
        }
      }
      const c = cnt > 0 ? dot / cnt : -1;
      const penalized = c - Math.abs(s) * 0.04;
      if (penalized > bestCorr) {
        bestCorr = penalized;
        bestS = s;
      }
    }
    pairShifts[i] = bestS;
    corrSum += Math.max(0, Math.min(1, (bestCorr + 0.35) / 1.25));
  }

  const rawShift = [0, 0, 0, 0];
  for (let i = 1; i < 4; i++) {
    rawShift[i] = rawShift[i - 1] + pairShifts[i - 1];
  }
  const avgShift = (rawShift[0] + rawShift[1] + rawShift[2] + rawShift[3]) * 0.25;

  for (let i = 0; i < 4; i++) {
    const slot = SLOTS[i];
    const clampedBins = Math.max(-2.5, Math.min(2.5, (rawShift[i] - avgShift) * 0.45));
    working[slot] = applySubtleVerticalShift(working[slot], wallWidths[slot], h, clampedBins / bins);
  }

  // 3. Poisson-style row-wise boundary RGB gradient equalization across all 4 corner seams
  const smoothWin = Math.max(4, Math.round(h * 0.06));

  // Precompute smoothed left & right edge RGB profiles for each wall
  const leftEdgeR = {} as Record<RoomWallSlotId, Float32Array>;
  const leftEdgeG = {} as Record<RoomWallSlotId, Float32Array>;
  const leftEdgeB = {} as Record<RoomWallSlotId, Float32Array>;
  const rightEdgeR = {} as Record<RoomWallSlotId, Float32Array>;
  const rightEdgeG = {} as Record<RoomWallSlotId, Float32Array>;
  const rightEdgeB = {} as Record<RoomWallSlotId, Float32Array>;

  const smoothProfile1D = (arr: Float32Array): Float32Array => {
    const out = new Float32Array(arr.length);
    for (let y = 0; y < arr.length; y++) {
      const y0 = Math.max(0, y - smoothWin);
      const y1 = Math.min(arr.length - 1, y + smoothWin);
      let s = 0;
      for (let k = y0; k <= y1; k++) s += arr[k];
      out[y] = s / (y1 - y0 + 1);
    }
    return out;
  };

  for (const slot of SLOTS) {
    const buf = working[slot];
    const sw = wallWidths[slot];
    const sampleEdgeCols = Math.max(3, Math.round(sw * 0.025));
    const lR = new Float32Array(h);
    const lG = new Float32Array(h);
    const lB = new Float32Array(h);
    const rR = new Float32Array(h);
    const rG = new Float32Array(h);
    const rB = new Float32Array(h);

    for (let y = 0; y < h; y++) {
      const row = y * sw;
      let slR = 0,
        slG = 0,
        slB = 0;
      let srR = 0,
        srG = 0,
        srB = 0;
      for (let dx = 0; dx < sampleEdgeCols; dx++) {
        const lo = (row + dx) << 2;
        slR += buf[lo];
        slG += buf[lo + 1];
        slB += buf[lo + 2];

        const ro = (row + (sw - 1 - dx)) << 2;
        srR += buf[ro];
        srG += buf[ro + 1];
        srB += buf[ro + 2];
      }
      lR[y] = slR / sampleEdgeCols;
      lG[y] = slG / sampleEdgeCols;
      lB[y] = slB / sampleEdgeCols;
      rR[y] = srR / sampleEdgeCols;
      rG[y] = srG / sampleEdgeCols;
      rB[y] = srB / sampleEdgeCols;
    }

    leftEdgeR[slot] = smoothProfile1D(lR);
    leftEdgeG[slot] = smoothProfile1D(lG);
    leftEdgeB[slot] = smoothProfile1D(lB);
    rightEdgeR[slot] = smoothProfile1D(rR);
    rightEdgeG[slot] = smoothProfile1D(rG);
    rightEdgeB[slot] = smoothProfile1D(rB);
  }

  const finalWalls = {} as Record<RoomWallSlotId, Uint8ClampedArray>;
  const clampDelta = (d: number) => (d < -62 ? -62 : d > 62 ? 62 : d);

  for (let i = 0; i < 4; i++) {
    const slot = SLOTS[i];
    const prevSlot = SLOTS[(i + 3) % 4]; // meets our LEFT edge with its RIGHT edge
    const nextSlot = SLOTS[(i + 1) % 4]; // meets our RIGHT edge with its LEFT edge

    const sw = wallWidths[slot];
    const decayL = new Float32Array(sw);
    const decayR = new Float32Array(sw);
    const aoXArr = new Float32Array(sw);
    for (let x = 0; x < sw; x++) {
      const u = x / Math.max(1, sw - 1);
      decayL[x] = Math.exp(-u / 0.16);
      decayR[x] = Math.exp(-(1 - u) / 0.16);
      const seamDist = u < 0.5 ? u : 1 - u;
      aoXArr[x] = 0.935 + 0.065 * smoothstep(0.0, 0.04, seamDist);
    }

    const src = working[slot];
    const out = new Uint8ClampedArray(src.length);

    for (let y = 0; y < h; y++) {
      const v = y / Math.max(1, h - 1);
      const seamY = v < 0.5 ? v : 1 - v;
      const aoY = 0.945 + 0.055 * smoothstep(0.0, 0.045, seamY);

      // Desired boundary RGB shift so our left edge meets prevSlot's right edge smoothly
      const dLeftR = clampDelta((rightEdgeR[prevSlot][y] - leftEdgeR[slot][y]) * 0.5);
      const dLeftG = clampDelta((rightEdgeG[prevSlot][y] - leftEdgeG[slot][y]) * 0.5);
      const dLeftB = clampDelta((rightEdgeB[prevSlot][y] - leftEdgeB[slot][y]) * 0.5);

      // Desired boundary RGB shift so our right edge meets nextSlot's left edge smoothly
      const dRightR = clampDelta((leftEdgeR[nextSlot][y] - rightEdgeR[slot][y]) * 0.5);
      const dRightG = clampDelta((leftEdgeG[nextSlot][y] - rightEdgeG[slot][y]) * 0.5);
      const dRightB = clampDelta((leftEdgeB[nextSlot][y] - rightEdgeB[slot][y]) * 0.5);

      const row = y * sw;
      for (let x = 0; x < sw; x++) {
        const wL = decayL[x];
        const wR = decayR[x];
        const ao = aoXArr[x] * aoY;
        const o = (row + x) << 2;

        const rr = ((src[o] + dLeftR * wL + dRightR * wR) * ao + 0.5) | 0;
        const gg = ((src[o + 1] + dLeftG * wL + dRightG * wR) * ao + 0.5) | 0;
        const bb = ((src[o + 2] + dLeftB * wL + dRightB * wR) * ao + 0.5) | 0;

        out[o] = rr < 0 ? 0 : rr > 255 ? 255 : rr;
        out[o + 1] = gg < 0 ? 0 : gg > 255 ? 255 : gg;
        out[o + 2] = bb < 0 ? 0 : bb > 255 ? 255 : bb;
        out[o + 3] = 255;
      }
    }

    finalWalls[slot] = out;
  }

  const seamMatchPct = Math.max(82, Math.min(99, Math.round(80 + (corrSum / 4) * 18)));
  return { walls: finalWalls, seamMatchPct };
}
