import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractCompassReading,
  getTurnGuidanceForTargetSlot,
  headingToWallSlot,
  normalizeHeadingDeg,
  signedAngleDeltaDeg,
} from './compassSensor';
import {
  calibrateFourWallCameras,
  computeExposureGains,
  stitchFourWallsToSeamlessRoom,
  type WallSourceBuffer,
} from './seamlessRoomStitcher';
import type { RoomWallSlotId } from '../types/pole';

/**
 * Raytraces a true perspective wide-angle camera image from the center of a synthetic 3D room:
 * - Back wall: Red (210, 60, 60)
 * - Right wall: Green (60, 190, 80)
 * - Front wall: Blue (60, 90, 210)
 * - Left wall: Gold (210, 180, 50)
 * - Floor: Warm Wood (176, 136, 96)
 * - Ceiling: White (242, 244, 248)
 * - Continuous horizontal trim stripe across ALL 4 walls at y = H * 0.40: Dark Charcoal (20, 20, 20)
 */
function renderSyntheticWideCameraPhoto(
  slot: RoomWallSlotId,
  W: number,
  D: number,
  H: number,
  width: number,
  height: number,
  hfovDeg: number,
  yawOffsetDeg = 0
): WallSourceBuffer {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const eyeY = H * 0.5;
  const halfW = W * 0.5;
  const halfD = D * 0.5;
  const baseYawDeg = slot === 'back' ? 0 : slot === 'right' ? 90 : slot === 'front' ? 180 : 270;
  const yawRad = ((baseYawDeg + yawOffsetDeg) * Math.PI) / 180;
  const sinY = Math.sin(yawRad);
  const cosY = Math.cos(yawRad);

  const tanHalfH = Math.tan(((hfovDeg * 0.5) * Math.PI) / 180);
  const aspect = width / height;
  const tanHalfV = tanHalfH / aspect;

  for (let py = 0; py < height; py++) {
    const ny = 1 - ((py + 0.5) / height) * 2;
    for (let px = 0; px < width; px++) {
      const nx = ((px + 0.5) / width) * 2 - 1;

      // Camera local ray: forward=(sinY, 0, -cosY), right=(cosY, 0, sinY), up=(0, 1, 0)
      const lx = nx * tanHalfH;
      const ly = ny * tanHalfV;
      const lz = 1;

      const rx = lz * sinY + lx * cosY;
      const ry = ly;
      const rz = -lz * cosY + lx * sinY;

      // Intersect ray from (0, eyeY, 0) with room box [-halfW, halfW] x [0, H] x [-halfD, halfD]
      let bestT = Infinity;
      let hitFace: 'back' | 'right' | 'front' | 'left' | 'floor' | 'ceiling' = 'back';

      if (rz < -1e-5) {
        const t = -halfD / rz;
        if (t > 0 && t < bestT) {
          bestT = t;
          hitFace = 'back';
        }
      }
      if (rz > 1e-5) {
        const t = halfD / rz;
        if (t > 0 && t < bestT) {
          bestT = t;
          hitFace = 'front';
        }
      }
      if (rx > 1e-5) {
        const t = halfW / rx;
        if (t > 0 && t < bestT) {
          bestT = t;
          hitFace = 'right';
        }
      }
      if (rx < -1e-5) {
        const t = -halfW / rx;
        if (t > 0 && t < bestT) {
          bestT = t;
          hitFace = 'left';
        }
      }
      if (ry < -1e-5) {
        const t = -eyeY / ry;
        if (t > 0 && t < bestT) {
          bestT = t;
          hitFace = 'floor';
        }
      }
      if (ry > 1e-5) {
        const t = (H - eyeY) / ry;
        if (t > 0 && t < bestT) {
          bestT = t;
          hitFace = 'ceiling';
        }
      }

      const hitY = eyeY + ry * bestT;
      let col: [number, number, number];
      if (hitFace === 'floor') col = [176, 136, 96];
      else if (hitFace === 'ceiling') col = [242, 244, 248];
      else if (Math.abs(hitY - H * 0.4) < 0.08) col = [20, 20, 20]; // continuous chair rail across all 4 walls
      else if (hitFace === 'back') col = [210, 60, 60];
      else if (hitFace === 'right') col = [60, 190, 80];
      else if (hitFace === 'front') col = [60, 90, 210];
      else col = [210, 180, 50];

      const o = (py * width + px) * 4;
      rgba[o] = col[0];
      rgba[o + 1] = col[1];
      rgba[o + 2] = col[2];
      rgba[o + 3] = 255;
    }
  }

  return { slot, rgba, width, height };
}

describe('compassSensor', () => {
  it('normalizes headings and computes shortest signed turn deltas', () => {
    assert.equal(normalizeHeadingDeg(-15), 345);
    assert.equal(normalizeHeadingDeg(725), 5);
    assert.equal(signedAngleDeltaDeg(350, 10), 20);
    assert.equal(signedAngleDeltaDeg(10, 350), -20);
  });

  it('maps live compass headings relative to Back Wall into the 4 room walls accurately', () => {
    const ref = 120; // Back wall faces 120° ESE
    assert.equal(headingToWallSlot(125, ref).slot, 'back');
    assert.equal(headingToWallSlot(125, ref).aligned, true);
    assert.equal(headingToWallSlot(212, ref).slot, 'right');
    assert.equal(headingToWallSlot(302, ref).slot, 'front');
    assert.equal(headingToWallSlot(28, ref).slot, 'left');

    const guide = getTurnGuidanceForTargetSlot(120, ref, 'right');
    assert.equal(guide.aligned, false);
    assert.equal(guide.deltaDeg, 90);
    assert.match(guide.label, /90° right/);
  });

  it('extracts compass heading from both iOS webkitCompassHeading and Android absolute alpha', () => {
    const ios = extractCompassReading({
      alpha: 10,
      beta: 92,
      gamma: -1,
      webkitCompassHeading: 142.5,
    });
    assert.ok(ios);
    assert.equal(ios.source, 'compass');
    assert.equal(ios.headingDeg, 142.5);
    assert.equal(ios.pitchDeg, 2);

    const android = extractCompassReading({
      alpha: 90,
      beta: 85,
      gamma: 0,
      absolute: true,
    });
    assert.ok(android);
    assert.equal(android.source, 'compass');
    assert.equal(android.headingDeg, 270);
    assert.equal(android.pitchDeg, -5);
  });
});

describe('seamlessRoomStitcher', () => {
  it('rectifies wide-angle 4-wall photos cleanly onto all 6 room faces with zero double-vision and matching corners', () => {
    const W = 4.2;
    const D = 4.2;
    const H = 2.74;
    const hfov = 104;

    const sources: Record<RoomWallSlotId, WallSourceBuffer> = {
      back: renderSyntheticWideCameraPhoto('back', W, D, H, 160, 120, hfov),
      right: renderSyntheticWideCameraPhoto('right', W, D, H, 160, 120, hfov),
      front: renderSyntheticWideCameraPhoto('front', W, D, H, 160, 120, hfov),
      left: renderSyntheticWideCameraPhoto('left', W, D, H, 160, 120, hfov),
    };

    const result = stitchFourWallsToSeamlessRoom(sources, W, D, H, {
      wallResolutionW: 96,
      wallResolutionH: 64,
      floorResolution: 64,
      lensFovDegOverride: hfov,
    });

    // 1. Center of Back wall should be pure Red (not green/yellow side wall bleed or white ceiling)
    const backMidO = (Math.floor(64 * 0.25) * 96 + 48) * 4;
    assert.ok(
      result.walls.back.rgba[backMidO] > result.walls.back.rgba[backMidO + 1] + 60,
      'Back wall center should be dominantly red'
    );

    // 2. Right edge of Back wall (near corner) should STILL be red, NOT green right-wall bleed!
    const backCornerO = (Math.floor(64 * 0.25) * 96 + 90) * 4;
    assert.ok(
      result.walls.back.rgba[backCornerO] > result.walls.back.rgba[backCornerO + 1] + 25,
      'Back wall near right corner should stay red without right-wall double vision'
    );

    // 3. Stitched Floor should capture the warm wood floor (R > G > B)
    const floorMidO = (32 * 64 + 32) * 4;
    assert.ok(
      result.floor.rgba[floorMidO] > result.floor.rgba[floorMidO + 2] + 35,
      'Stitched 3D floor should project real warm-wood floor pixels from bottom of photos'
    );

    // 4. Stitched Ceiling should capture the bright white ceiling (> 200 across RGB)
    const ceilMidO = (32 * 64 + 32) * 4;
    assert.ok(
      result.ceiling.rgba[ceilMidO] > 200 && result.ceiling.rgba[ceilMidO + 2] > 200,
      'Stitched 3D ceiling should project real bright ceiling pixels from top of photos'
    );

    // 5. Continuous chair-rail dark stripe at y = H * 0.40 (vFrac = 0.60 -> py ≈ 38) meets at same row on Back-Right & Right-Left!
    const findDarkestRow = (buf: { width: number; height: number; rgba: Uint8ClampedArray }, px: number) => {
      let minLuma = Infinity;
      let minRow = -1;
      for (let py = 12; py < buf.height - 12; py++) {
        const o = (py * buf.width + px) * 4;
        const luma = buf.rgba[o] + buf.rgba[o + 1] + buf.rgba[o + 2];
        if (luma < minLuma) {
          minLuma = luma;
          minRow = py;
        }
      }
      return minRow;
    };

    const backRightStripeRow = findDarkestRow(result.walls.back, 92);
    const rightLeftStripeRow = findDarkestRow(result.walls.right, 3);
    assert.ok(
      Math.abs(backRightStripeRow - rightLeftStripeRow) <= 1,
      `Corner stripe rows should align seamlessly (got back=${backRightStripeRow}, right=${rightLeftStripeRow})`
    );
  });

  it('uses phone compass headings to align slight real-world yaw deviations', () => {
    const W = 4.0;
    const D = 4.0;
    const H = 2.74;
    const sources: Record<RoomWallSlotId, WallSourceBuffer> = {
      back: {
        ...renderSyntheticWideCameraPhoto('back', W, D, H, 64, 48, 98),
        orientation: { headingDeg: 100, pitchDeg: 1, rollDeg: 0, source: 'compass' },
      },
      right: {
        ...renderSyntheticWideCameraPhoto('right', W, D, H, 64, 48, 98),
        orientation: { headingDeg: 196, pitchDeg: -2, rollDeg: 0, source: 'compass' },
      },
      front: {
        ...renderSyntheticWideCameraPhoto('front', W, D, H, 64, 48, 98),
        orientation: { headingDeg: 280, pitchDeg: 0, rollDeg: 0, source: 'compass' },
      },
      left: {
        ...renderSyntheticWideCameraPhoto('left', W, D, H, 64, 48, 98),
        orientation: { headingDeg: 8, pitchDeg: 1, rollDeg: 0, source: 'compass' },
      },
    };

    const cal = calibrateFourWallCameras(sources, W, D, 98);
    assert.equal(cal.compassAligned, true);
    assert.ok(cal.seamMatchPct >= 75);
    // Right wall was aimed 6 deg past ideal 90 deg -> yaw should reflect positive offset
    const rightDeg = (cal.calibrations.right.yawRad * 180) / Math.PI;
    assert.ok(rightDeg > 92 && rightDeg < 100, `Expected right wall yaw ~96 deg, got ${rightDeg}`);
  });

  it('equalizes brightness gently between dim and bright walls', () => {
    const makeFlat = (slot: RoomWallSlotId, val: number): WallSourceBuffer => {
      const rgba = new Uint8ClampedArray(32 * 32 * 4);
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = val;
        rgba[i + 1] = val;
        rgba[i + 2] = val;
        rgba[i + 3] = 255;
      }
      return { slot, rgba, width: 32, height: 32 };
    };
    const gains = computeExposureGains({
      back: makeFlat('back', 90),
      right: makeFlat('right', 190),
      front: makeFlat('front', 150),
      left: makeFlat('left', 150),
    });
    assert.ok(gains.back.gainR > 1.1, 'Dark wall should be gently lifted');
    assert.ok(gains.right.gainR < 0.92, 'Overbright wall should be gently tamed');
  });
});
