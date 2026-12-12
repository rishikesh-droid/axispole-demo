import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeWallPixelsForWireframe,
  detectLocalWallObjects,
  estimateFourWallDimensions,
  getVisibleWallSlots,
  rotateWallSlotsClockwise,
  swapWallSlots,
  WALL_SLOT_META,
  WALL_SLOT_ORDER,
} from './fourWallReconstructor.ts';

describe('fourWallReconstructor', () => {
  it('orders wall capture as Front Facing -> Back Wall -> Left Side -> Right Side', () => {
    assert.deepEqual(WALL_SLOT_ORDER, ['back', 'front', 'left', 'right']);
    assert.equal(WALL_SLOT_META.back.title, 'Front Facing');
    assert.equal(WALL_SLOT_META.back.stepNumber, 1);
    assert.equal(WALL_SLOT_META.front.title, 'Back Wall');
    assert.equal(WALL_SLOT_META.front.stepNumber, 2);
    assert.equal(WALL_SLOT_META.left.title, 'Left Side');
    assert.equal(WALL_SLOT_META.left.stepNumber, 3);
    assert.equal(WALL_SLOT_META.right.title, 'Right Side');
    assert.equal(WALL_SLOT_META.right.stepNumber, 4);
  });

  it('maps all 4 cutaway view modes to exact wall visibility', () => {
    assert.deepEqual(getVisibleWallSlots('full'), {
      back: true,
      right: true,
      front: true,
      left: true,
    });
    assert.deepEqual(getVisibleWallSlots('front-open'), {
      back: true,
      right: true,
      front: false,
      left: true,
    });
    assert.deepEqual(getVisibleWallSlots('back-left'), {
      back: true,
      right: false,
      front: false,
      left: true,
    });
    assert.deepEqual(getVisibleWallSlots('back-right'), {
      back: true,
      right: true,
      front: false,
      left: false,
    });
  });

  it('swaps two misplaced wall slots without mutating original map', () => {
    const original = { back: 'B', right: 'R', front: 'F', left: 'L' };
    const swapped = swapWallSlots(original, 'left', 'right');
    assert.deepEqual(swapped, { back: 'B', right: 'L', front: 'F', left: 'R' });
    assert.equal(original.right, 'R');
  });

  it('rotates all 4 walls 90 degrees clockwise in one click', () => {
    const original = { back: '1', right: '2', front: '3', left: '4' };
    const rotated = rotateWallSlotsClockwise(original);
    assert.deepEqual(rotated, { back: '4', right: '1', front: '2', left: '3' });
  });

  it('estimates room width and depth automatically from 4 wall aspect ratios without squaring', () => {
    const wideRoom = estimateFourWallDimensions(
      { back: 1.8, front: 1.75, left: 1.15, right: 1.2 },
      274
    );
    assert.ok(wideRoom.roomWidthM > wideRoom.roomDepthM + 1.0);
    assert.ok(wideRoom.roomWidthM >= 4.4 && wideRoom.roomWidthM <= 9.5);
    assert.ok(wideRoom.roomDepthM >= 2.8 && wideRoom.roomDepthM <= 4.0);
    assert.equal(wideRoom.ceilingHeightCm, 274);
  });

  it('preserves narrow rectangular corridor proportions instead of stretching portrait rooms into squares', () => {
    const narrowEndWall = {
      tl: { u: 0.22, v: 0.21 },
      tr: { u: 0.78, v: 0.21 },
      br: { u: 0.78, v: 0.79 },
      bl: { u: 0.22, v: 0.79 },
      confidence: 0.9,
      source: 'cv-auto' as const,
    };
    const closeSideWall = {
      tl: { u: 0.04, v: 0.08 },
      tr: { u: 0.96, v: 0.08 },
      br: { u: 0.96, v: 0.92 },
      bl: { u: 0.04, v: 0.92 },
      confidence: 0.9,
      source: 'cv-auto' as const,
    };

    const corridor = estimateFourWallDimensions(
      { back: 0.75, front: 0.75, left: 0.75, right: 0.75 },
      274,
      { back: narrowEndWall, front: narrowEndWall, left: closeSideWall, right: closeSideWall }
    );
    // Narrow corridor end wall must stay genuinely narrower (~2.0-2.6m) than corridor length (~3.4-4.6m)
    assert.ok(
      corridor.roomWidthM >= 1.8 && corridor.roomWidthM <= 2.75,
      `expected true narrow corridor width (~2.3m), got ${corridor.roomWidthM}`
    );
    assert.ok(
      corridor.roomDepthM > corridor.roomWidthM + 0.85,
      `expected rectangular corridor depth >> width, got ${corridor.roomWidthM}m x ${corridor.roomDepthM}m`
    );
    assert.ok(
      corridor.ceilingHeightCm >= 260 && corridor.ceilingHeightCm <= 340,
      `expected calculated realistic height, got ${corridor.ceilingHeightCm}`
    );

    // Pulling Front/Back cyan depth dots outward must increase roomDepthM without stretching roomWidthM
    const deeperCorridor = estimateFourWallDimensions(
      { back: 0.75, front: 0.75, left: 0.75, right: 0.75 },
      274,
      {
        back: {
          ...narrowEndWall,
          depthQuad: {
            tl: { u: -0.08, v: -0.08 },
            tr: { u: 1.08, v: -0.08 },
            br: { u: 1.08, v: 1.08 },
            bl: { u: -0.08, v: 1.08 },
          },
        },
        front: narrowEndWall,
        left: closeSideWall,
        right: closeSideWall,
      }
    );
    assert.equal(deeperCorridor.roomWidthM, corridor.roomWidthM);
    assert.ok(
      deeperCorridor.roomDepthM > corridor.roomDepthM + 0.35,
      `expected outward depth dots to increase roomDepthM (${corridor.roomDepthM} -> ${deeperCorridor.roomDepthM})`
    );
  });

  it('calculates ~6 ft (~1.83 m) width accurately for a narrow reception room with framed end walls', () => {
    const wRoom = estimateFourWallDimensions(
      { back: 0.75, front: 0.75, left: 0.75, right: 0.75 },
      274,
      {
        back: {
          tl: { u: 0.3364, v: 0.2448 },
          tr: { u: 0.9346, v: 0.2448 },
          br: { u: 0.9346, v: 0.7762 },
          bl: { u: 0.3364, v: 0.7762 },
          confidence: 0.85,
          source: 'cv-auto',
        },
        front: {
          tl: { u: 0.1617, v: 0.2259 },
          tr: { u: 0.6075, v: 0.2587 },
          br: { u: 0.6075, v: 0.945 },
          bl: { u: 0.1495, v: 0.945 },
          confidence: 0.82,
          source: 'cv-auto',
        },
        left: {
          tl: { u: 0.0654, v: 0.2867 },
          tr: { u: 0.8505, v: 0.3566 },
          br: { u: 0.8505, v: 0.945 },
          bl: { u: 0.0654, v: 0.945 },
          confidence: 0.8,
          source: 'cv-auto',
        },
        right: {
          tl: { u: 0.1121, v: 0.2378 },
          tr: { u: 0.8131, v: 0.1818 },
          br: { u: 0.8131, v: 0.945 },
          bl: { u: 0.1121, v: 0.945 },
          confidence: 0.84,
          source: 'cv-auto',
        },
      }
    );

    const widthFt = wRoom.roomWidthM * 3.28084;
    assert.ok(
      widthFt >= 5.6 && widthFt <= 6.4,
      `expected W-room width ~6.0 ft (5.6..6.4 ft), got ${widthFt.toFixed(2)} ft (${wRoom.roomWidthM} m)`
    );
    assert.ok(
      wRoom.roomDepthM > wRoom.roomWidthM + 0.65,
      `expected rectangular W-room depth > width + 0.65m, got ${wRoom.roomWidthM}m x ${wRoom.roomDepthM}m`
    );
  });

  it('extracts crisp CAD edges and floor obstacles from a synthetic wall image', () => {
    const w = 96;
    const h = 72;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Light neutral wall background with a dark rectangular doorway/cabinet in the center-bottom
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const isDarkBlock = x >= 32 && x <= 62 && y >= 34 && y <= 64;
        const val = isDarkBlock ? 45 : 235;
        rgba[o] = val;
        rgba[o + 1] = val;
        rgba[o + 2] = val;
        rgba[o + 3] = 255;
      }
    }

    const result = analyzeWallPixelsForWireframe(rgba, w, h, 'back');
    assert.equal(result.cadPixels.length, w * h * 4);
    assert.equal(result.blueprintPixels.length, w * h * 4);
    // Check that 1px Canny NMS places a crisp dark CAD line right on the x=31|32 step edge
    // while keeping adjacent non-edge pixels clean drafting paper (> 230)
    const edgeLeftOffset = (48 * w + 31) * 4;
    const edgeRightOffset = (48 * w + 32) * 4;
    const minEdgeInk = Math.min(result.cadPixels[edgeLeftOffset], result.cadPixels[edgeRightOffset]);
    const maxEdgeInk = Math.max(result.cadPixels[edgeLeftOffset], result.cadPixels[edgeRightOffset]);
    const bgOffset = (20 * w + 10) * 4;
    assert.ok(minEdgeInk < 160, 'expected crisp dark 1px CAD line on the vertical step edge');
    assert.ok(maxEdgeInk > 220, 'expected 1px NMS thinning so the edge does not bloat to 2+ pixels');
    assert.ok(result.cadPixels[bgOffset] > 230, 'expected clean light drafting paper background');
    assert.ok(result.detectedObstacles.length >= 1, 'expected floor-resting block obstacle to be detected');
  });

  it('produces pure #FFFFFF PhotoCAD drafting paper without shadow wash while tracing chromatic logo borders', () => {
    const w = 120;
    const h = 90;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Warm shaded wood wall (mid-dark gray-brown) with an iso-luminant bright blue logo rectangle in the center
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const isBlueLogo = x >= 44 && x <= 76 && y >= 24 && y <= 50;
        if (isBlueLogo) {
          rgba[o] = 28;
          rgba[o + 1] = 112;
          rgba[o + 2] = 235;
        } else {
          // Subtle smooth lighting gradient across wall (must stay pure white paper, zero gray wash)
          const grad = Math.round(98 + (x / w) * 14);
          rgba[o] = grad + 18;
          rgba[o + 1] = grad;
          rgba[o + 2] = grad - 14;
        }
        rgba[o + 3] = 255;
      }
    }

    const result = analyzeWallPixelsForWireframe(rgba, w, h, 'back');
    const paperOffset = (12 * w + 12) * 4;
    assert.equal(result.cadPixels[paperOffset], 255, 'expected pure white #FFFFFF PhotoCAD paper R');
    assert.equal(result.cadPixels[paperOffset + 1], 255, 'expected pure white #FFFFFF PhotoCAD paper G');
    assert.equal(result.cadPixels[paperOffset + 2], 255, 'expected pure white #FFFFFF PhotoCAD paper B');

    // Chromatic logo left edge around x = 43..44 should have a crisp dark ink line (< 110)
    const inkA = result.cadPixels[(36 * w + 43) * 4];
    const inkB = result.cadPixels[(36 * w + 44) * 4];
    assert.ok(
      Math.min(inkA, inkB) < 110,
      `expected crisp dark PhotoCAD ink along chromatic blue logo border, got (${inkA}, ${inkB})`
    );
  });

  it('detectLocalWallObjects ignores vertical wood slats while classifying flanking tall plants and a wide sofa accurately', () => {
    // Wall 0: Floor-to-ceiling vertical wood slats + two tall green potted plants flanking left & right
    const w = 160;
    const h = 120;
    const plantWallRgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        // Repeating vertical wood slats from ceiling to floor
        const isDarkGap = x % 6 < 2;
        let r = isDarkGap ? 52 : 148;
        let g = isDarkGap ? 38 : 108;
        let b = isDarkGap ? 28 : 74;

        // Left tall potted plant (u ~ 0.08..0.28, v ~ 0.34..0.98)
        const inLeftLeaf = x >= 14 && x <= 44 && y >= 40 && y <= 98;
        const inLeftPot = x >= 22 && x <= 36 && y > 98 && y <= 118;
        // Right tall potted plant (u ~ 0.72..0.92, v ~ 0.34..0.98)
        const inRightLeaf = x >= 116 && x <= 146 && y >= 40 && y <= 98;
        const inRightPot = x >= 124 && x <= 138 && y > 98 && y <= 118;

        if (inLeftLeaf || inRightLeaf) {
          r = 38;
          g = 112;
          b = 44;
        } else if (inLeftPot || inRightPot) {
          r = 34;
          g = 36;
          b = 40;
        }
        plantWallRgba[o] = r;
        plantWallRgba[o + 1] = g;
        plantWallRgba[o + 2] = b;
        plantWallRgba[o + 3] = 255;
      }
    }

    const detectedPlants = detectLocalWallObjects(plantWallRgba, w, h, 0, 2.0, 2.74);
    const plants = detectedPlants.filter((o) => o.type === 'plant');
    assert.equal(
      plants.length,
      2,
      `expected 2 flanking potted plants and 0 false slats, got ${JSON.stringify(detectedPlants)}`
    );
    assert.ok(
      plants.every((p) => p.variant === 'tall-tree' && p.heightM >= 1.2 && p.widthM >= 0.3 && p.widthM <= 0.85),
      `expected tall-tree physical dimensions, got ${JSON.stringify(plants)}`
    );

    // Wall 1: Clean light-gray corridor wall + wide dark-charcoal floor-resting sofa (u ~ 0.20..0.82, v ~ 0.64..0.98)
    const sofaWallRgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const inSofa = x >= 32 && x <= 132 && y >= 76 && y <= 118;
        sofaWallRgba[o] = inSofa ? 54 : 226;
        sofaWallRgba[o + 1] = inSofa ? 56 : 228;
        sofaWallRgba[o + 2] = inSofa ? 62 : 230;
        sofaWallRgba[o + 3] = 255;
      }
    }

    const detectedSofa = detectLocalWallObjects(sofaWallRgba, w, h, 1, 4.2, 2.74);
    assert.equal(detectedSofa.length, 1, `expected 1 sofa on side wall, got ${JSON.stringify(detectedSofa)}`);
    assert.equal(detectedSofa[0].type, 'sofa');
    assert.ok(
      detectedSofa[0].widthM >= 1.8 && detectedSofa[0].widthM <= 3.1,
      `expected realistic sofa width (1.8..3.1m), got ${detectedSofa[0].widthM}m`
    );
    assert.ok(
      detectedSofa[0].depthM >= 0.7 && detectedSofa[0].depthM <= 1.05,
      `expected realistic sofa depth (0.7..1.05m), got ${detectedSofa[0].depthM}m`
    );
  });
});
