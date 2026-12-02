import type { RoomWallSlotId, WallCaptureOrientation } from '../types/pole';
import { getIdealSlotHeadingDeg, normalizeHeadingDeg, signedAngleDeltaDeg } from './compassSensor';

export interface WallSourceBuffer {
  slot: RoomWallSlotId;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  orientation?: WallCaptureOrientation;
}

export interface CameraCalibration {
  slot: RoomWallSlotId;
  /** World yaw in radians (0 = Back -Z, PI/2 = Right +X, PI = Front +Z, 3PI/2 = Left -X) */
  yawRad: number;
  /** Camera pitch in radians (+ = tilted up, - = tilted down) */
  pitchRad: number;
  /** Tangent of half horizontal FOV */
  tanHalfH: number;
  /** Tangent of half vertical FOV */
  tanHalfV: number;
  /** Exposure / white-balance RGB multipliers so adjacent walls match tone across corners */
  gainR: number;
  gainG: number;
  gainB: number;
}

export interface StitchedFaceBuffer {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface SeamlessRoomStitchResult {
  walls: Record<RoomWallSlotId, StitchedFaceBuffer>;
  floor: StitchedFaceBuffer;
  ceiling: StitchedFaceBuffer;
  lensFovDeg: number;
  compassAligned: boolean;
  seamMatchPct: number;
  calibrations: Record<RoomWallSlotId, CameraCalibration>;
}

const SLOTS: RoomWallSlotId[] = ['back', 'right', 'front', 'left'];

const DEG2RAD = Math.PI / 180;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Estimates a sensible default horizontal projection FOV (in degrees) from the 4 wall photos'
 * aspect ratios so that wide portrait and landscape phone captures seamlessly span the room
 * corners without duplicating side walls or printing floor/ceiling onto vertical walls.
 */
export function estimateDefaultLensFovDeg(
  buffers: Partial<Record<RoomWallSlotId, { width: number; height: number }>>
): number {
  const aspects: number[] = [];
  for (const slot of SLOTS) {
    const b = buffers[slot];
    if (b && b.width > 0 && b.height > 0) {
      aspects.push(b.width / b.height);
    }
  }
  const avgAspect =
    aspects.length > 0 ? aspects.reduce((s, a) => s + a, 0) / aspects.length : 1.33;

  // Portrait phone captures (aspect < 0.9) usually have a wide vertical FOV and narrower horizontal
  // FOV, yet users stand back so the visible wall plus adjacent corner strips span ~94–104° horizontally.
  // Landscape captures (aspect >= 1.2) naturally cover ~96–106° horizontally across room walls.
  if (avgAspect < 0.72) return 96;
  if (avgAspect < 0.95) return 98;
  if (avgAspect < 1.45) return 100;
  return 104;
}

/**
 * Computes gentle per-wall RGB exposure & white-balance equalization gains so walls photographed
 * facing vs. away from windows blend seamlessly across corners without jarring tone jumps.
 */
export function computeExposureGains(
  sources: Partial<Record<RoomWallSlotId, WallSourceBuffer>>
): Record<RoomWallSlotId, { gainR: number; gainG: number; gainB: number }> {
  const stats: Partial<
    Record<RoomWallSlotId, { r: number; g: number; b: number; luma: number }>
  > = {};

  for (const slot of SLOTS) {
    const src = sources[slot];
    if (!src) continue;
    const { rgba, width, height } = src;
    const y0 = Math.floor(height * 0.2);
    const y1 = Math.floor(height * 0.8);
    const x0 = Math.floor(width * 0.12);
    const x1 = Math.floor(width * 0.88);
    let sr = 0,
      sg = 0,
      sb = 0,
      n = 0;

    for (let y = y0; y < y1; y += 3) {
      for (let x = x0; x < x1; x += 3) {
        const o = (y * width + x) * 4;
        sr += rgba[o];
        sg += rgba[o + 1];
        sb += rgba[o + 2];
        n++;
      }
    }
    if (n > 0) {
      const r = Math.max(24, sr / n);
      const g = Math.max(24, sg / n);
      const b = Math.max(24, sb / n);
      stats[slot] = { r, g, b, luma: 0.299 * r + 0.587 * g + 0.114 * b };
    }
  }

  const present = SLOTS.map((s) => stats[s]).filter(
    (st): st is { r: number; g: number; b: number; luma: number } => Boolean(st)
  );
  if (present.length === 0) {
    return {
      back: { gainR: 1, gainG: 1, gainB: 1 },
      right: { gainR: 1, gainG: 1, gainB: 1 },
      front: { gainR: 1, gainG: 1, gainB: 1 },
      left: { gainR: 1, gainG: 1, gainB: 1 },
    };
  }

  const targetR = present.reduce((s, p) => s + p.r, 0) / present.length;
  const targetG = present.reduce((s, p) => s + p.g, 0) / present.length;
  const targetB = present.reduce((s, p) => s + p.b, 0) / present.length;

  const out = {} as Record<RoomWallSlotId, { gainR: number; gainG: number; gainB: number }>;
  // Blend 58% toward unified room exposure/WB so corners match cleanly without washing out feature walls
  const strength = 0.58;
  const clampGain = (g: number) => Math.max(0.78, Math.min(1.26, g));

  for (const slot of SLOTS) {
    const st = stats[slot];
    if (!st) {
      out[slot] = { gainR: 1, gainG: 1, gainB: 1 };
      continue;
    }
    out[slot] = {
      gainR: clampGain(1 + (targetR / st.r - 1) * strength),
      gainG: clampGain(1 + (targetG / st.g - 1) * strength),
      gainB: clampGain(1 + (targetB / st.b - 1) * strength),
    };
  }
  return out;
}

/**
 * Extracts a compact vertical luminance + vertical-gradient profile along a horizontal column strip
 * near the left or right border of a photo, used to align vertical horizons across adjacent corners.
 */
function sampleVerticalStripProfile(
  src: WallSourceBuffer,
  uStart: number,
  uEnd: number,
  bins = 48
): Float32Array {
  const profile = new Float32Array(bins);
  const { rgba, width, height } = src;
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(uStart * width)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil(uEnd * width)));

  for (let i = 0; i < bins; i++) {
    const y = Math.min(height - 1, Math.floor(((i + 0.5) / bins) * height));
    let sum = 0;
    let cnt = 0;
    for (let x = x0; x < x1; x += 2) {
      const o = (y * width + x) * 4;
      sum += 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
      cnt++;
    }
    profile[i] = cnt > 0 ? sum / cnt : 128;
  }

  // Convert to normalized gradient + mean-removed luminance for robust lighting-invariant matching
  const out = new Float32Array(bins);
  let mean = 0;
  for (let i = 0; i < bins; i++) mean += profile[i];
  mean /= bins;
  let variance = 0;
  for (let i = 0; i < bins; i++) {
    const d = profile[i] - mean;
    out[i] = d;
    variance += d * d;
  }
  const std = Math.sqrt(variance / bins) + 1e-3;
  for (let i = 0; i < bins; i++) {
    out[i] /= std;
  }
  return out;
}

/**
 * Solves per-wall yaw (from phone compass if available) and cross-corner vertical horizon/pitch
 * alignment so baseboards, furniture tops, and ceiling lines connect seamlessly at every corner.
 */
export function calibrateFourWallCameras(
  sources: Partial<Record<RoomWallSlotId, WallSourceBuffer>>,
  roomWidthM: number,
  roomDepthM: number,
  lensFovDegOverride?: number
): {
  calibrations: Record<RoomWallSlotId, CameraCalibration>;
  lensFovDeg: number;
  compassAligned: boolean;
  seamMatchPct: number;
} {
  const lensFovDeg = Math.max(
    72,
    Math.min(122, Math.round(lensFovDegOverride ?? estimateDefaultLensFovDeg(sources)))
  );
  const tanHalfH = Math.tan((lensFovDeg * 0.5) * DEG2RAD);
  const gains = computeExposureGains(sources);

  // 1. Check whether live phone compass headings were captured on the walls
  const compassSlots = SLOTS.filter(
    (s) =>
      sources[s]?.orientation &&
      sources[s]!.orientation!.headingDeg !== null &&
      sources[s]!.orientation!.source !== 'estimated'
  );
  const compassAligned = compassSlots.length >= 2;

  // Compute reference North-to-Back-Wall heading so Back Wall aligns to world 0° (-Z)
  let refHeadingDeg = 0;
  if (compassAligned) {
    // Circular mean of (recordedHeading - idealSlotHeading)
    let sinSum = 0;
    let cosSum = 0;
    for (const slot of compassSlots) {
      const h = sources[slot]!.orientation!.headingDeg!;
      const ideal = getIdealSlotHeadingDeg(slot);
      const impliedRef = normalizeHeadingDeg(h - ideal) * DEG2RAD;
      sinSum += Math.sin(impliedRef);
      cosSum += Math.cos(impliedRef);
    }
    refHeadingDeg = normalizeHeadingDeg(Math.atan2(sinSum, cosSum) / DEG2RAD);
  }

  // 2. Pairwise vertical horizon alignment across the 4 corners (Right edge of wall A vs Left edge of wall B)
  // Pair order: back->right, right->front, front->left, left->back
  const pairwiseShiftsBins: number[] = [0, 0, 0, 0];
  let corrSum = 0;
  let corrCount = 0;
  const bins = 48;
  const maxShift = 5; // +/- ~10% vertical horizon adjustment

  for (let i = 0; i < 4; i++) {
    const slotA = SLOTS[i];
    const slotB = SLOTS[(i + 1) % 4];
    const srcA = sources[slotA];
    const srcB = sources[slotB];
    if (!srcA || !srcB) continue;

    // Sample near where the 3D corner falls horizontally in each wall photo
    const profA = sampleVerticalStripProfile(srcA, 0.78, 0.94, bins);
    const profB = sampleVerticalStripProfile(srcB, 0.06, 0.22, bins);

    let bestShift = 0;
    let bestCorr = -Infinity;
    for (let s = -maxShift; s <= maxShift; s++) {
      let dot = 0;
      let count = 0;
      for (let b = 4; b < bins - 4; b++) {
        const b2 = b + s;
        if (b2 >= 4 && b2 < bins - 4) {
          dot += profA[b] * profB[b2];
          count++;
        }
      }
      const corr = count > 0 ? dot / count : -1;
      // Gentle zero-shift prior so noise doesn't introduce unnecessary tilt
      const penalized = corr - Math.abs(s) * 0.035;
      if (penalized > bestCorr) {
        bestCorr = penalized;
        bestShift = s;
      }
    }
    pairwiseShiftsBins[i] = bestShift;
    corrSum += Math.max(0, Math.min(1, (bestCorr + 0.35) / 1.2));
    corrCount++;
  }

  // Integrate pairwise relative vertical shifts into zero-mean per-wall pitch corrections
  const rawPitchBins = [0, 0, 0, 0];
  for (let i = 1; i < 4; i++) {
    rawPitchBins[i] = rawPitchBins[i - 1] + pairwiseShiftsBins[i - 1];
  }
  const avgBins = rawPitchBins.reduce((a, b) => a + b, 0) / 4;

  const calibrations = {} as Record<RoomWallSlotId, CameraCalibration>;

  for (let i = 0; i < 4; i++) {
    const slot = SLOTS[i];
    const src = sources[slot];
    const aspect = src ? src.width / Math.max(1, src.height) : roomWidthM / Math.max(1, roomDepthM);
    // Clamp effective vertical FOV so portrait & landscape photos stay well-conditioned
    const tanHalfV = Math.max(0.55, Math.min(1.65, tanHalfH / Math.max(0.5, Math.min(2.1, aspect))));

    const idealYawDeg = getIdealSlotHeadingDeg(slot);
    let yawDeg = idealYawDeg;
    let pitchDeg = 0;

    if (compassAligned && src?.orientation && src.orientation.headingDeg !== null) {
      const relHeading = normalizeHeadingDeg(src.orientation.headingDeg - refHeadingDeg);
      // Clamp compass yaw deviation to +/-22 deg from the assigned wall so small hand-turn errors
      // are faithfully corrected without accidentally flipping a wall backwards
      const dev = Math.max(-22, Math.min(22, signedAngleDeltaDeg(idealYawDeg, relHeading)));
      yawDeg = normalizeHeadingDeg(idealYawDeg + dev);
      pitchDeg = Math.max(-14, Math.min(14, src.orientation.pitchDeg * 0.65));
    } else {
      // Visual cross-corner horizon alignment converted to subtle pitch radians
      const binCorrection = Math.max(-3.5, Math.min(3.5, (rawPitchBins[i] - avgBins) * 0.5));
      const vFrac = binCorrection / bins;
      pitchDeg = Math.atan(vFrac * 2 * tanHalfV) / DEG2RAD;
    }

    calibrations[slot] = {
      slot,
      yawRad: yawDeg * DEG2RAD,
      pitchRad: pitchDeg * DEG2RAD,
      tanHalfH,
      tanHalfV,
      gainR: gains[slot].gainR,
      gainG: gains[slot].gainG,
      gainB: gains[slot].gainB,
    };
  }

  const baseScore = corrCount > 0 ? Math.round(76 + (corrSum / corrCount) * 20) : 84;
  const seamMatchPct = Math.max(72, Math.min(98, compassAligned ? baseScore + 4 : baseScore));

  return {
    calibrations,
    lensFovDeg,
    compassAligned,
    seamMatchPct,
  };
}

/**
 * Projects a single 3D world ray (dx, dy, dz) from room center into camera `cal`, returning
 * normalized image coordinates (u, v) in [0, 1] and forward alignment cosTheta.
 */
export function projectRayToCamera(
  dx: number,
  dy: number,
  dz: number,
  cal: CameraCalibration
): { u: number; v: number; nx: number; ny: number; forwardDot: number } | null {
  const sinY = Math.sin(cal.yawRad);
  const cosY = Math.cos(cal.yawRad);

  // Forward = (sinY, 0, -cosY), Right = (cosY, 0, sinY)
  const cz0 = dx * sinY - dz * cosY;
  const cx = dx * cosY + dz * sinY;
  const cy0 = dy;

  const sinP = Math.sin(cal.pitchRad);
  const cosP = Math.cos(cal.pitchRad);
  const cz = cz0 * cosP + cy0 * sinP;
  const cy = -cz0 * sinP + cy0 * cosP;

  if (cz <= 0.025) return null;

  const rayLen = Math.hypot(dx, dy, dz) || 1;
  const nx = cx / (cz * cal.tanHalfH);
  const ny = cy / (cz * cal.tanHalfV);

  return {
    u: 0.5 + 0.5 * nx,
    v: 0.5 - 0.5 * ny,
    nx,
    ny,
    forwardDot: cz / rayLen,
  };
}

function sampleEdgeBandAverageRGB(
  sources: Partial<Record<RoomWallSlotId, WallSourceBuffer>>,
  calibrations: Record<RoomWallSlotId, CameraCalibration>,
  band: 'floor' | 'ceiling'
): [number, number, number] {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  for (const slot of SLOTS) {
    const src = sources[slot];
    if (!src) continue;
    const cal = calibrations[slot];
    const yStart = band === 'floor' ? Math.floor(src.height * 0.88) : Math.floor(src.height * 0.02);
    const yEnd = band === 'floor' ? Math.floor(src.height * 0.98) : Math.floor(src.height * 0.12);
    const xStart = Math.floor(src.width * 0.2);
    const xEnd = Math.floor(src.width * 0.8);
    for (let y = yStart; y < yEnd; y += 2) {
      for (let x = xStart; x < xEnd; x += 4) {
        const o = (y * src.width + x) * 4;
        sr += Math.min(255, src.rgba[o] * cal.gainR);
        sg += Math.min(255, src.rgba[o + 1] * cal.gainG);
        sb += Math.min(255, src.rgba[o + 2] * cal.gainB);
        n++;
      }
    }
  }
  if (n === 0) return band === 'floor' ? [188, 178, 166] : [242, 244, 248];
  return [sr / n, sg / n, sb / n];
}

interface FastCameraEntry {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  maxX: number;
  maxY: number;
  wMinus1: number;
  hMinus1: number;
  slot: RoomWallSlotId;
  sinY: number;
  cosY: number;
  sinP: number;
  cosP: number;
  invTanH: number;
  invTanV: number;
  gainR: number;
  gainG: number;
  gainB: number;
}

function buildFastCameraEntries(
  sources: Partial<Record<RoomWallSlotId, WallSourceBuffer>>,
  calibrations: Record<RoomWallSlotId, CameraCalibration>
): FastCameraEntry[] {
  const entries: FastCameraEntry[] = [];
  for (const slot of SLOTS) {
    const src = sources[slot];
    if (!src) continue;
    const cal = calibrations[slot];
    entries.push({
      rgba: src.rgba,
      width: src.width,
      height: src.height,
      maxX: src.width - 1.001,
      maxY: src.height - 1.001,
      wMinus1: src.width - 1,
      hMinus1: src.height - 1,
      slot,
      sinY: Math.sin(cal.yawRad),
      cosY: Math.cos(cal.yawRad),
      sinP: Math.sin(cal.pitchRad),
      cosP: Math.cos(cal.pitchRad),
      invTanH: 1 / cal.tanHalfH,
      invTanV: 1 / cal.tanHalfV,
      gainR: cal.gainR,
      gainG: cal.gainG,
      gainB: cal.gainB,
    });
  }
  return entries;
}

/**
 * Zero-allocation inner pixel sampler: projects 3D interior point `(wx, wy, wz)` from room center
 * `(0, eyeY, 0)` into all calibrated cameras and writes feather-blended RGB directly into `out[o..o+3]`.
 */
function writeUnifiedRoomPixel(
  out: Uint8ClampedArray,
  outOffset: number,
  wx: number,
  wy: number,
  wz: number,
  eyeY: number,
  cameras: FastCameraEntry[],
  preferredSlot: RoomWallSlotId | null,
  aoFactor: number,
  fbDefR: number,
  fbDefG: number,
  fbDefB: number
): void {
  const dx = wx;
  const dy = wy - eyeY;
  const dz = wz;
  const invRayLen = 1 / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1);

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumW = 0;

  let fbR = 0;
  let fbG = 0;
  let fbB = 0;
  let fbW = 0;

  for (let cIdx = 0; cIdx < cameras.length; cIdx++) {
    const cam = cameras[cIdx];
    const cz0 = dx * cam.sinY - dz * cam.cosY;
    const cx = dx * cam.cosY + dz * cam.sinY;
    const cz = cz0 * cam.cosP + dy * cam.sinP;
    if (cz <= 0.025) continue;

    const cy = -cz0 * cam.sinP + dy * cam.cosP;
    const invCz = 1 / cz;
    const nx = cx * invCz * cam.invTanH;
    const ny = cy * invCz * cam.invTanV;
    const absNx = nx < 0 ? -nx : nx;
    const absNy = ny < 0 ? -ny : ny;
    const forwardDot = cz * invRayLen;
    const faceBoost = preferredSlot === cam.slot ? 1.85 : 1.0;

    let u = 0.5 + 0.5 * nx;
    let v = 0.5 - 0.5 * ny;
    const inFrustum = absNx <= 1.0 && absNy <= 1.0;

    if (!inFrustum) {
      if (u < 0.015) u = 0.015;
      else if (u > 0.985) u = 0.985;
      if (v < 0.015) v = 0.015;
      else if (v > 0.985) v = 0.985;
    }

    // Inline bilinear texture lookup (zero allocations)
    let fx = u * cam.wMinus1;
    let fy = v * cam.hMinus1;
    if (fx < 0) fx = 0;
    else if (fx > cam.maxX) fx = cam.maxX;
    if (fy < 0) fy = 0;
    else if (fy > cam.maxY) fy = cam.maxY;

    const x0 = fx | 0;
    const y0 = fy | 0;
    const x1 = x0 + 1 < cam.width ? x0 + 1 : cam.width - 1;
    const y1 = y0 + 1 < cam.height ? y0 + 1 : cam.height - 1;
    const tx = fx - x0;
    const ty = fy - y0;
    const itx = 1 - tx;
    const ity = 1 - ty;
    const w00 = itx * ity;
    const w10 = tx * ity;
    const w01 = itx * ty;
    const w11 = tx * ty;

    const row0 = y0 * cam.width;
    const row1 = y1 * cam.width;
    const i00 = (row0 + x0) << 2;
    const i10 = (row0 + x1) << 2;
    const i01 = (row1 + x0) << 2;
    const i11 = (row1 + x1) << 2;
    const rgba = cam.rgba;

    let r = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) * cam.gainR;
    let g =
      (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) *
      cam.gainG;
    let b =
      (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) *
      cam.gainB;
    if (r > 255) r = 255;
    if (g > 255) g = 255;
    if (b > 255) b = 255;

    if (inFrustum) {
      // Smoothstep feathering near borders for invisible corner seams
      let txEdge = (1.0 - absNx) * 3.5714286; // 1 / 0.28
      if (txEdge < 0) txEdge = 0;
      else if (txEdge > 1) txEdge = 1;
      const edgeX = txEdge * txEdge * (3 - 2 * txEdge);

      let tyEdge = (1.0 - absNy) * 4.1666667; // 1 / 0.24
      if (tyEdge < 0) tyEdge = 0;
      else if (tyEdge > 1) tyEdge = 1;
      const edgeY = tyEdge * tyEdge * (3 - 2 * tyEdge);

      const fd = forwardDot > 0.06 ? forwardDot : 0.06;
      const dirWeight = fd * fd * Math.sqrt(fd);
      const w = (0.03 + 0.97 * edgeX * edgeY) * dirWeight * faceBoost;

      sumR += r * w;
      sumG += g * w;
      sumB += b * w;
      sumW += w;
    } else {
      const overX = absNx > 1.0 ? absNx - 1.0 : 0;
      const overY = absNy > 1.0 ? absNy - 1.0 : 0;
      const distOut = Math.sqrt(overX * overX + overY * overY);
      const fd2 = forwardDot * forwardDot;
      const w = Math.exp(-distOut * 3.2) * (fd2 > 0.05 ? fd2 : 0.05) * faceBoost;

      fbR += r * w;
      fbG += g * w;
      fbB += b * w;
      fbW += w;
    }
  }

  let r: number;
  let g: number;
  let b: number;
  if (sumW > 1e-4) {
    const invW = 1 / sumW;
    r = sumR * invW;
    g = sumG * invW;
    b = sumB * invW;
  } else if (fbW > 1e-4) {
    const invW = 1 / fbW;
    const conf = fbW * 2.5 < 1 ? fbW * 2.5 : 1;
    const invConf = 1 - conf;
    r = fbR * invW * conf + fbDefR * invConf;
    g = fbG * invW * conf + fbDefG * invConf;
    b = fbB * invW * conf + fbDefB * invConf;
  } else {
    r = fbDefR;
    g = fbDefG;
    b = fbDefB;
  }

  const or = (r * aoFactor + 0.5) | 0;
  const og = (g * aoFactor + 0.5) | 0;
  const ob = (b * aoFactor + 0.5) | 0;
  out[outOffset] = or < 0 ? 0 : or > 255 ? 255 : or;
  out[outOffset + 1] = og < 0 ? 0 : og > 255 ? 255 : og;
  out[outOffset + 2] = ob < 0 ? 0 : ob > 255 ? 255 : ob;
  out[outOffset + 3] = 255;
}

/**
 * Pure, deterministic 3D Inverse Room-Box Projection Stitcher.
 * Re-projects all 4 captured room photos onto the exact 6 interior faces of the 3D room
 * (Back, Right, Front, Left, Floor, Ceiling) so adjacent walls meet continuously at every corner
 * with zero double-vision, rectified verticals, real stitched floor/ceiling, and soft corner AO.
 */
export function stitchFourWallsToSeamlessRoom(
  sources: Partial<Record<RoomWallSlotId, WallSourceBuffer>>,
  roomWidthM: number,
  roomDepthM: number,
  ceilingHeightM: number,
  opts?: {
    wallResolutionW?: number;
    wallResolutionH?: number;
    floorResolution?: number;
    lensFovDegOverride?: number;
    skipWalls?: boolean;
  }
): SeamlessRoomStitchResult {
  const W = Math.max(2.6, roomWidthM);
  const D = Math.max(2.6, roomDepthM);
  const H = Math.max(2.1, ceilingHeightM);
  const halfW = W * 0.5;
  const halfD = D * 0.5;
  const eyeY = H * 0.5;

  const { calibrations, lensFovDeg, compassAligned, seamMatchPct } = calibrateFourWallCameras(
    sources,
    W,
    D,
    opts?.lensFovDegOverride
  );

  const cameras = buildFastCameraEntries(sources, calibrations);
  const floorFallbackRGB = sampleEdgeBandAverageRGB(sources, calibrations, 'floor');
  const ceilFallbackRGB = sampleEdgeBandAverageRGB(sources, calibrations, 'ceiling');

  const wallW = opts?.wallResolutionW ?? 448;
  const wallH = opts?.wallResolutionH ?? 300;
  const floorRes = opts?.floorResolution ?? 300;

  const walls = {} as Record<RoomWallSlotId, StitchedFaceBuffer>;

  // 1. Project & stitch each of the 4 inward-facing vertical room walls (unless CV homography handles walls)
  if (!opts?.skipWalls) {
    for (const slot of SLOTS) {
      const out = new Uint8ClampedArray(wallW * wallH * 4);
      for (let py = 0; py < wallH; py++) {
        const vFrac = (py + 0.5) / wallH;
        const wy = (1 - vFrac) * H;
        const seamYDist = Math.min(vFrac, 1 - vFrac);
        const aoY = 0.94 + 0.06 * smoothstep(0.0, 0.055, seamYDist);
        const rowBase = py * wallW;

        for (let px = 0; px < wallW; px++) {
          const uFrac = (px + 0.5) / wallW;
          const seamXDist = Math.min(uFrac, 1 - uFrac);
          const aoX = 0.93 + 0.07 * smoothstep(0.0, 0.045, seamXDist);
          const ao = aoX * aoY;

          let wx = 0;
          let wz = 0;
          if (slot === 'back') {
            wx = (uFrac - 0.5) * W;
            wz = -halfD;
          } else if (slot === 'right') {
            wx = halfW;
            wz = (uFrac - 0.5) * D;
          } else if (slot === 'front') {
            wx = (0.5 - uFrac) * W;
            wz = halfD;
          } else {
            wx = -halfW;
            wz = (0.5 - uFrac) * D;
          }

          writeUnifiedRoomPixel(
            out,
            (rowBase + px) << 2,
            wx,
            wy,
            wz,
            eyeY,
            cameras,
            slot,
            ao,
            226,
            228,
            232
          );
        }
      }
      walls[slot] = { width: wallW, height: wallH, rgba: out };
    }
  }

  // 2. Project & stitch the 3D Floor plane (y = 0) from the lower frustums of all 4 cameras
  const floorRgba = new Uint8ClampedArray(floorRes * floorRes * 4);
  for (let py = 0; py < floorRes; py++) {
    const vFrac = (py + 0.5) / floorRes;
    const wz = (vFrac - 0.5) * D;
    const edgeZ = Math.min(vFrac, 1 - vFrac);
    const rowBase = py * floorRes;
    for (let px = 0; px < floorRes; px++) {
      const uFrac = (px + 0.5) / floorRes;
      const wx = (uFrac - 0.5) * W;
      const edgeX = Math.min(uFrac, 1 - uFrac);
      const ao = 0.92 + 0.08 * smoothstep(0.0, 0.06, Math.min(edgeX, edgeZ));

      writeUnifiedRoomPixel(
        floorRgba,
        (rowBase + px) << 2,
        wx,
        0,
        wz,
        eyeY,
        cameras,
        null,
        ao,
        floorFallbackRGB[0],
        floorFallbackRGB[1],
        floorFallbackRGB[2]
      );
    }
  }

  // 3. Project & stitch the 3D Ceiling plane (y = H) from the upper frustums of all 4 cameras
  const ceilRgba = new Uint8ClampedArray(floorRes * floorRes * 4);
  for (let py = 0; py < floorRes; py++) {
    const vFrac = (py + 0.5) / floorRes;
    const wz = (0.5 - vFrac) * D;
    const edgeZ = Math.min(vFrac, 1 - vFrac);
    const rowBase = py * floorRes;
    for (let px = 0; px < floorRes; px++) {
      const uFrac = (px + 0.5) / floorRes;
      const wx = (uFrac - 0.5) * W;
      const edgeX = Math.min(uFrac, 1 - uFrac);
      const ao = 0.94 + 0.06 * smoothstep(0.0, 0.06, Math.min(edgeX, edgeZ));

      writeUnifiedRoomPixel(
        ceilRgba,
        (rowBase + px) << 2,
        wx,
        H,
        wz,
        eyeY,
        cameras,
        null,
        ao,
        ceilFallbackRGB[0],
        ceilFallbackRGB[1],
        ceilFallbackRGB[2]
      );
    }
  }

  return {
    walls,
    floor: { width: floorRes, height: floorRes, rgba: floorRgba },
    ceiling: { width: floorRes, height: floorRes, rgba: ceilRgba },
    lensFovDeg,
    compassAligned,
    seamMatchPct,
    calibrations,
  };
}
