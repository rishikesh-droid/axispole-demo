import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeWallPixelsForWireframe,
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
});
