import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDefaultDepthQuad,
  computeDepthExpansionFromQuad,
  detectWallCornerQuad,
  evaluateRoomAlignmentSummary,
  evaluateWallAlignmentQuality,
  mergeFourWarpedWallsSeamlessly,
  sanitizeAiDetectedWallQuad,
  scaleCornerQuad,
  solveHomography,
  warpWallWithHomography,
} from './cvCornerWarp';
import type { RoomWallSlotId, WallCornerQuad } from '../types/pole';

/**
 * Generates a synthetic perspective wall photo where the interior facing wall sits inside
 * the specified normalized quad `(tl, tr, br, bl)` surrounded by darker side walls, bright
 * ceiling, and warm floor — matching a real wide-angle room photograph.
 */
function makeSyntheticPerspectiveRoomWall(
  w: number,
  h: number,
  quad: { uL: number; uR: number; vT: number; vB: number },
  wallRgb: [number, number, number] = [210, 214, 222]
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const o = (y * w + x) * 4;
      let r = wallRgb[0];
      let g = wallRgb[1];
      let b = wallRgb[2];

      if (v < quad.vT) {
        // Bright ceiling band
        r = 248;
        g = 249;
        b = 252;
      } else if (v > quad.vB) {
        // Warm wood floor band
        r = 128;
        g = 104;
        b = 82;
      } else if (u < quad.uL || u > quad.uR) {
        // Shaded side walls meeting at the vertical room corners
        r = 84;
        g = 88;
        b = 98;
      } else {
        // Interior wall with subtle vertical architectural slats
        const stripe = Math.floor(((u - quad.uL) / (quad.uR - quad.uL)) * 16) % 2 === 0 ? 6 : -6;
        r = Math.max(0, Math.min(255, wallRgb[0] + stripe));
        g = Math.max(0, Math.min(255, wallRgb[1] + stripe));
        b = Math.max(0, Math.min(255, wallRgb[2] + stripe));
      }

      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

test('detectWallCornerQuad accurately detects all 4 architectural room corners and initializes depthQuad', () => {
  const w = 240;
  const h = 180;
  const truth = { uL: 0.16, uR: 0.84, vT: 0.18, vB: 0.82 };
  const img = makeSyntheticPerspectiveRoomWall(w, h, truth);

  const detected = detectWallCornerQuad(img, w, h);

  assert.equal(detected.source, 'cv-auto');
  assert.ok(detected.confidence >= 0.65, `Expected high confidence, got ${detected.confidence}`);
  assert.ok(
    Math.abs(detected.tl.u - truth.uL) < 0.045,
    `TL.u mismatch: got ${detected.tl.u}, expected ~${truth.uL}`
  );
  assert.ok(
    Math.abs(detected.tr.u - truth.uR) < 0.045,
    `TR.u mismatch: got ${detected.tr.u}, expected ~${truth.uR}`
  );
  assert.ok(
    Math.abs(detected.tl.v - truth.vT) < 0.045,
    `TL.v mismatch: got ${detected.tl.v}, expected ~${truth.vT}`
  );
  assert.ok(
    Math.abs(detected.bl.v - truth.vB) < 0.045,
    `BL.v mismatch: got ${detected.bl.v}, expected ~${truth.vB}`
  );
  assert.ok(detected.depthQuad, 'Expected auto-initialized depthQuad');
  assert.ok(detected.depthQuad!.tl.u < detected.tl.u, 'Expected D-TL outward to the left of TL');
  assert.ok(detected.depthQuad!.tr.u > detected.tr.u, 'Expected D-TR outward to the right of TR');
});

test('detectWallCornerQuad preserves narrow corridor end walls without snapping back to full width', () => {
  const w = 180;
  const h = 240;
  const truth = { uL: 0.32, uR: 0.68, vT: 0.22, vB: 0.78 };
  const img = makeSyntheticPerspectiveRoomWall(w, h, truth);

  const detected = detectWallCornerQuad(img, w, h);
  const detectedSpan = detected.tr.u - detected.tl.u;

  assert.ok(
    detectedSpan >= 0.25 && detectedSpan <= 0.48,
    `Expected narrow corridor span ~0.36, got ${detectedSpan}`
  );
});

test('detectWallCornerQuad ignores dark foreground sofa backrest on close side walls instead of truncating floor line', () => {
  const w = 180;
  const h = 240;
  const truth = { uL: 0.06, uR: 0.88, vT: 0.22, vB: 0.94 };
  const img = makeSyntheticPerspectiveRoomWall(w, h, truth, [225, 224, 222]);
  // Paint a high-contrast dark charcoal sofa backrest across v = 0.72..0.93 inside the wall
  for (let y = Math.floor(h * 0.72); y < Math.floor(h * 0.93); y++) {
    for (let x = Math.floor(w * 0.08); x < Math.floor(w * 0.86); x++) {
      const o = (y * w + x) * 4;
      img[o] = 36;
      img[o + 1] = 38;
      img[o + 2] = 42;
    }
  }

  const detected = detectWallCornerQuad(img, w, h);
  const avgBotV = (detected.bl.v + detected.br.v) * 0.5;
  assert.ok(
    avgBotV >= 0.86,
    `Expected bottom floor corners below sofa (>= 0.86), got ${avgBotV}`
  );
});

test('computeDepthExpansionFromQuad increases monotonically as cyan depth dots move outward', () => {
  const base: WallCornerQuad = {
    tl: { u: 0.25, v: 0.22 },
    tr: { u: 0.75, v: 0.22 },
    br: { u: 0.75, v: 0.78 },
    bl: { u: 0.25, v: 0.78 },
    confidence: 0.9,
    source: 'cv-auto',
  };
  const shallow: WallCornerQuad = {
    ...base,
    depthQuad: {
      tl: { u: 0.2, v: 0.18 },
      tr: { u: 0.8, v: 0.18 },
      br: { u: 0.8, v: 0.82 },
      bl: { u: 0.2, v: 0.82 },
    },
  };
  const mid: WallCornerQuad = {
    ...base,
    depthQuad: computeDefaultDepthQuad(base),
  };
  const deep: WallCornerQuad = {
    ...base,
    depthQuad: {
      tl: { u: -0.06, v: -0.05 },
      tr: { u: 1.06, v: -0.05 },
      br: { u: 1.06, v: 1.05 },
      bl: { u: -0.06, v: 1.05 },
    },
  };

  const eShallow = computeDepthExpansionFromQuad(shallow);
  const eMid = computeDepthExpansionFromQuad(mid);
  const eDeep = computeDepthExpansionFromQuad(deep);

  assert.ok(eShallow < eMid && eMid < eDeep, `Expected ${eShallow} < ${eMid} < ${eDeep}`);
});

test('solveHomography and warpWallWithHomography rectify skewed quad and strip side-wall bleed', () => {
  const w = 200;
  const h = 150;
  const truth = { uL: 0.18, uR: 0.82, vT: 0.2, vB: 0.8 };
  const img = makeSyntheticPerspectiveRoomWall(w, h, truth, [205, 195, 185]);

  const quad: WallCornerQuad = {
    tl: { u: truth.uL, v: truth.vT },
    tr: { u: truth.uR, v: truth.vT },
    br: { u: truth.uR, v: truth.vB },
    bl: { u: truth.uL, v: truth.vB },
    confidence: 0.92,
    source: 'cv-auto',
  };

  const H = solveHomography(
    [
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 1 },
      { u: 0, v: 1 },
    ],
    [quad.tl, quad.tr, quad.br, quad.bl]
  );
  // Check exact mapping of (0,0) -> tl and (1,1) -> br
  const m0x = H[2] / H[8];
  const m0y = H[5] / H[8];
  assert.ok(Math.abs(m0x - truth.uL) < 1e-6);
  assert.ok(Math.abs(m0y - truth.vT) < 1e-6);

  const outW = 128;
  const outH = 96;
  const warped = warpWallWithHomography(img, w, h, quad, outW, outH);

  // Sample corners inside warped wall (5% inset) — should be pure wall color (~205,195,185),
  // NOT dark side wall (84) or brown floor (128) or white ceiling (248)!
  const checkPixelIsWall = (px: number, py: number) => {
    const o = (py * outW + px) * 4;
    assert.ok(warped[o] >= 185 && warped[o] <= 220, `Expected wall R ~205 at (${px},${py}), got ${warped[o]}`);
    assert.ok(warped[o + 1] >= 175 && warped[o + 1] <= 212, `Expected wall G ~195 at (${px},${py}), got ${warped[o + 1]}`);
  };
  checkPixelIsWall(6, 6);
  checkPixelIsWall(outW - 7, 6);
  checkPixelIsWall(6, outH - 7);
  checkPixelIsWall(outW - 7, outH - 7);
});

test('mergeFourWarpedWallsSeamlessly supports rectangular variable-width walls and eliminates corner jumps', () => {
  const fbW = 64;
  const lrW = 128;
  const h = 64;
  const fillWall = (w: number, r: number, g: number, b: number) => {
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < buf.length; i += 4) {
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = 255;
    }
    return buf;
  };

  // Narrow Front/Back (64x64) + Long Left/Right (128x64), with big lighting difference across corner
  const walls: Record<RoomWallSlotId, Uint8ClampedArray> = {
    back: fillWall(fbW, 220, 218, 215),
    right: fillWall(lrW, 120, 118, 115),
    front: fillWall(fbW, 195, 192, 188),
    left: fillWall(lrW, 165, 162, 160),
  };

  const merged = mergeFourWarpedWallsSeamlessly(
    walls,
    { back: fbW, front: fbW, left: lrW, right: lrW },
    h
  );

  assert.equal(merged.walls.back.length, fbW * h * 4);
  assert.equal(merged.walls.right.length, lrW * h * 4);

  // Compare right edge of Back wall vs left edge of Right wall at mid-height
  const midY = Math.floor(h / 2);
  const backRightO = (midY * fbW + (fbW - 1)) * 4;
  const rightLeftO = (midY * lrW + 0) * 4;
  const seamDiff = Math.abs(merged.walls.back[backRightO] - merged.walls.right[rightLeftO]);

  assert.ok(
    seamDiff < 10,
    `Expected seamless corner merge (< 10 luma delta), got ${seamDiff} (backR=${merged.walls.back[backRightO]}, rightL=${merged.walls.right[rightLeftO]})`
  );
  assert.ok(merged.seamMatchPct >= 82 && merged.seamMatchPct <= 99);
});

test('scaleCornerQuad scales symmetrically around quad centroid and clamps bounds', () => {
  const q: WallCornerQuad = {
    tl: { u: 0.15, v: 0.15 },
    tr: { u: 0.85, v: 0.15 },
    br: { u: 0.85, v: 0.85 },
    bl: { u: 0.15, v: 0.85 },
    confidence: 0.9,
    source: 'cv-auto',
  };
  const zoomed = scaleCornerQuad(q, 0.9);
  assert.ok(zoomed.tl.u > q.tl.u && zoomed.tr.u < q.tr.u);
  assert.ok(zoomed.tl.v > q.tl.v && zoomed.bl.v < q.bl.v);
  assert.ok(zoomed.depthQuad);
});

test('evaluateWallAlignmentQuality scores clean aligned quads higher than skewed low-confidence quads', () => {
  const cleanQuad: WallCornerQuad = {
    tl: { u: 0.1, v: 0.1 },
    tr: { u: 0.9, v: 0.1 },
    br: { u: 0.9, v: 0.9 },
    bl: { u: 0.1, v: 0.9 },
    confidence: 0.94,
    source: 'cv-auto',
  };
  const skewedQuad: WallCornerQuad = {
    tl: { u: 0.25, v: 0.1 },
    tr: { u: 0.72, v: 0.26 },
    br: { u: 0.85, v: 0.72 },
    bl: { u: 0.12, v: 0.82 },
    confidence: 0.56,
    source: 'cv-auto',
  };

  const cleanEval = evaluateWallAlignmentQuality(cleanQuad);
  const skewedEval = evaluateWallAlignmentQuality(skewedQuad);

  assert.equal(cleanEval.grade, 'excellent');
  assert.ok(cleanEval.scorePct >= 88, `expected clean score >= 88, got ${cleanEval.scorePct}`);
  assert.ok(
    cleanEval.scorePct > skewedEval.scorePct + 18,
    `expected clean (${cleanEval.scorePct}) >> skewed (${skewedEval.scorePct})`
  );

  const summary = evaluateRoomAlignmentSummary({
    back: cleanQuad,
    front: cleanQuad,
    left: cleanQuad,
    right: cleanQuad,
  });
  assert.equal(summary.evaluatedCount, 4);
  assert.equal(summary.grade, 'excellent');
});

test('detectWallCornerQuad resists high-contrast vertical wood slats and locks onto outer room corners', () => {
  const w = 240;
  const h = 180;
  const truth = { uL: 0.14, uR: 0.86, vT: 0.16, vB: 0.84 };
  const img = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const o = (y * w + x) * 4;
      let r: number;
      let g: number;
      let b: number;
      if (v < truth.vT) {
        r = 242;
        g = 243;
        b = 246;
      } else if (v > truth.vB) {
        r = 228;
        g = 226;
        b = 222;
      } else if (u < truth.uL || u > truth.uR) {
        // Cool gray concrete side walls
        r = 164;
        g = 168;
        b = 176;
      } else {
        // High-contrast vertical wood slats every 6px (dark shadow groove vs warm walnut slat)
        const slatIdx = Math.floor(x / 3);
        const isGroove = slatIdx % 2 === 0;
        r = isGroove ? 42 : 148;
        g = isGroove ? 28 : 96;
        b = isGroove ? 20 : 62;
      }
      img[o] = r;
      img[o + 1] = g;
      img[o + 2] = b;
      img[o + 3] = 255;
    }
  }

  const detected = detectWallCornerQuad(img, w, h);
  assert.ok(
    Math.abs(detected.tl.u - truth.uL) < 0.06,
    `Slatted wall TL.u snapped to slat instead of corner: got ${detected.tl.u}, expected ~${truth.uL}`
  );
  assert.ok(
    Math.abs(detected.tr.u - truth.uR) < 0.06,
    `Slatted wall TR.u snapped to slat instead of corner: got ${detected.tr.u}, expected ~${truth.uR}`
  );
  assert.ok(
    Math.abs(detected.tl.v - truth.vT) < 0.06,
    `Slatted wall ceiling TL.v mismatch: got ${detected.tl.v}, expected ~${truth.vT}`
  );
});

test('detectWallCornerQuad finds faint white ceiling seam instead of mid-wall logo or artwork', () => {
  const w = 240;
  const h = 180;
  const truth = { uL: 0.15, uR: 0.85, vT: 0.15, vB: 0.85 };
  const img = makeSyntheticPerspectiveRoomWall(w, h, truth, [202, 200, 196]);
  // Add a bright blue wall logo / framed art across v = 0.28..0.46, u = 0.32..0.68
  for (let y = Math.floor(h * 0.28); y < Math.floor(h * 0.46); y++) {
    for (let x = Math.floor(w * 0.32); x < Math.floor(w * 0.68); x++) {
      const o = (y * w + x) * 4;
      img[o] = 28;
      img[o + 1] = 104;
      img[o + 2] = 235;
    }
  }

  const detected = detectWallCornerQuad(img, w, h);
  const avgTopV = (detected.tl.v + detected.tr.v) * 0.5;
  assert.ok(
    Math.abs(avgTopV - truth.vT) < 0.06,
    `Expected ceiling line near ${truth.vT}, got ${avgTopV}`
  );
});

test('sanitizeAiDetectedWallQuad validates perspective quads and rejects degenerate or inverted corners', () => {
  const valid = sanitizeAiDetectedWallQuad({
    tl: { u: 0.12, v: 0.14 },
    tr: { u: 0.88, v: 0.11 },
    br: { u: 0.9, v: 0.86 },
    bl: { u: 0.1, v: 0.84 },
    confidence: 0.93,
  });
  assert.ok(valid, 'Expected valid AI quad to pass sanitization');
  assert.equal(valid!.source, 'cv-auto');
  assert.ok(valid!.confidence >= 0.85);
  assert.ok(valid!.depthQuad, 'Expected depthQuad to be initialized on AI quad');

  // Inverted top/bottom corners should be rejected
  const inverted = sanitizeAiDetectedWallQuad({
    tl: { u: 0.15, v: 0.85 },
    tr: { u: 0.85, v: 0.85 },
    br: { u: 0.85, v: 0.15 },
    bl: { u: 0.15, v: 0.15 },
    confidence: 0.9,
  });
  assert.equal(inverted, null);

  // Tiny quad (<20% span) should be rejected
  const tiny = sanitizeAiDetectedWallQuad({
    tl: { u: 0.45, v: 0.45 },
    tr: { u: 0.55, v: 0.45 },
    br: { u: 0.55, v: 0.55 },
    bl: { u: 0.45, v: 0.55 },
    confidence: 0.9,
  });
  assert.equal(tiny, null);
});

