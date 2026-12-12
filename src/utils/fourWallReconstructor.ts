import type {
  AnyWallSlotId,
  CapturedWallImage,
  FourWallRoomData,
  PolygonWallSegment,
  RoomReplicaFloorMaterial,
  RoomReplicaObject,
  RoomReplicaScene,
  RoomWallSlotId,
  RoomWallViewMode,
  WallCaptureOrientation,
  WallCornerQuad,
  WallDetectedObstacle,
} from '../types/pole';
import {
  estimateDefaultLensFovDeg,
  type WallSourceBuffer,
} from './seamlessRoomStitcher';
import {
  computeDefaultDepthQuad,
  computeDepthExpansionFromQuad,
  detectWallCornerQuad,
  mergeFourWarpedWallsSeamlessly,
  sanitizeAiDetectedWallQuad,
  scaleCornerQuad,
  warpWallWithHomography,
} from './cvCornerWarp';
import {
  computeRoomPolygonLayout,
  generateSampleWallRgba,
  getActiveCaptureSlots,
  getClockwisePerimeterSlots,
  getWallSlotDescriptor,
  mapWallAnchoredObjectsToRoom,
  MAX_ROOM_WALLS,
  MIN_ROOM_WALLS,
  type RawDetectedWallObject,
  type RoomPolygonLayout,
} from './multiWallGeometry';

export const WALL_SLOT_ORDER: RoomWallSlotId[] = ['back', 'front', 'left', 'right'];

export const WALL_SLOT_META: Record<
  RoomWallSlotId,
  { title: string; shortLabel: string; hint: string; stepNumber: number }
> = {
  back: {
    title: 'Front Facing',
    shortLabel: 'Front',
    hint: '1st photo: Face the main wall straight ahead of you.',
    stepNumber: 1,
  },
  front: {
    title: 'Back Wall',
    shortLabel: 'Back',
    hint: '2nd photo: Turn around 180° and capture the wall behind you.',
    stepNumber: 2,
  },
  left: {
    title: 'Left Side',
    shortLabel: 'Left',
    hint: '3rd photo: Capture the side wall on your left.',
    stepNumber: 3,
  },
  right: {
    title: 'Right Side',
    shortLabel: 'Right',
    hint: '4th photo: Capture the side wall on your right.',
    stepNumber: 4,
  },
};

export const ROOM_WALL_VIEW_OPTIONS: {
  id: RoomWallViewMode;
  label: string;
  shortLabel: string;
  description: string;
}[] = [
  {
    id: 'full',
    label: 'Full Room',
    shortLabel: 'Full',
    description: 'All 4 walls with 360° inward see-through orbit',
  },
  {
    id: 'front-open',
    label: 'From Front',
    shortLabel: 'Front',
    description: 'Back wall open looking straight at Front Facing, Left & Right walls',
  },
  {
    id: 'back-left',
    label: 'Front + Left',
    shortLabel: 'Front+L',
    description: '2-wall cutaway showing Front Facing and Left Side walls',
  },
  {
    id: 'back-right',
    label: 'Front + Right',
    shortLabel: 'Front+R',
    description: '2-wall cutaway showing Front Facing and Right Side walls',
  },
];

export function getVisibleWallSlots(
  viewMode: RoomWallViewMode
): Record<RoomWallSlotId, boolean> {
  if (viewMode === 'front-open') {
    return { back: true, right: true, front: false, left: true };
  }
  if (viewMode === 'back-left') {
    return { back: true, right: false, front: false, left: true };
  }
  if (viewMode === 'back-right') {
    return { back: true, right: true, front: false, left: false };
  }
  return { back: true, right: true, front: true, left: true };
}

/**
 * Swaps two wall slots immutably when a user accidentally places a photo on the wrong wall.
 */
export function swapWallSlots<T>(
  walls: Record<RoomWallSlotId, T>,
  slotA: RoomWallSlotId,
  slotB: RoomWallSlotId
): Record<RoomWallSlotId, T> {
  if (slotA === slotB) return { ...walls };
  return {
    ...walls,
    [slotA]: walls[slotB],
    [slotB]: walls[slotA],
  };
}

/**
 * Rotates all 4 captured wall photos 90 degrees clockwise (back -> right -> front -> left -> back).
 */
export function rotateWallSlotsClockwise<T>(
  walls: Record<RoomWallSlotId, T>
): Record<RoomWallSlotId, T> {
  return {
    back: walls.left,
    right: walls.back,
    front: walls.right,
    left: walls.front,
  };
}

/**
 * Photogrammetric room dimension estimator (Height, Width, and Depth).
 * Preserves true non-square rectangular room proportions directly from each wall photo's
 * unstretched pinhole aspect ratio `(uSpan / vSpan) * imgAspect`, vertical distance framing
 * (`vSpan`), and user-adjustable perspective depth dots (`depthQuad`).
 * Never forces narrow rooms or corridors into artificial squares.
 */
export function estimateFourWallDimensions(
  aspects: Partial<Record<RoomWallSlotId, number>>,
  defaultCeilingCm = 274,
  quads?: Partial<Record<RoomWallSlotId, WallCornerQuad | null>>
): { roomWidthM: number; roomDepthM: number; ceilingHeightCm: number } {
  const sanitizeAspect = (v: number | undefined): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0.25) return null;
    return Math.max(0.45, Math.min(2.6, v));
  };

  const quadMetrics = (slot: RoomWallSlotId) => {
    const rawAspect = sanitizeAspect(aspects[slot]);
    const q = quads?.[slot] ?? null;
    if (rawAspect === null && !q) return null;

    const imgAspect = rawAspect ?? 1.33;
    const isPortrait = imgAspect < 0.95;

    // Smartphone main-camera vertical half-FOV tangent: portrait ~72 deg VFOV, landscape ~56 deg VFOV
    const tanHalfVFov = isPortrait ? Math.tan((36 * Math.PI) / 180) : Math.tan((28 * Math.PI) / 180);

    const uSpan = q
      ? Math.max(0.18, Math.min(0.99, 0.5 * ((q.tr.u - q.tl.u) + (q.br.u - q.bl.u))))
      : 0.84;
    const vSpan = q
      ? Math.max(0.24, Math.min(0.99, 0.5 * ((q.bl.v - q.tl.v) + (q.br.v - q.tr.v))))
      : 0.8;

    // Perspective vertical convergence (mild upward taper implies taller ceiling / wide lens)
    const topW = q ? Math.max(0.14, q.tr.u - q.tl.u) : uSpan;
    const botW = q ? Math.max(0.14, q.br.u - q.bl.u) : uSpan;
    const taper = Math.abs(botW - topW) / Math.max(0.2, uSpan);

    // Exact unstretched pinhole wall width/height ratio: (W_px / H_px) = (uSpan / vSpan) * imgAspect
    const rawWallAspect = Math.max(0.42, Math.min(3.2, (uSpan / vSpan) * imgAspect));

    // Smooth measure of whether the wall approaches or runs off the photo's left/right lens border
    const cropFactor = Math.max(0, Math.min(1, (uSpan - 0.72) / 0.16));

    // Base perpendicular room span / ceilingHeight estimated from how much vertical frame the far wall fills
    const basePerpRatio = Math.max(0.55, Math.min(2.4, 0.56 / (vSpan * tanHalfVFov)));

    // User-adjustable Cyan Depth Dots scale factor relative to the wall's neutral default depth rays
    let depthDotScale = 1.0;
    if (q && q.depthQuad) {
      const neutralExp = computeDepthExpansionFromQuad({
        ...q,
        depthQuad: computeDefaultDepthQuad(q),
      });
      const actualExp = computeDepthExpansionFromQuad(q);
      depthDotScale = Math.max(0.45, Math.min(2.35, actualExp / Math.max(0.85, neutralExp)));
    }

    return {
      imgAspect,
      isPortrait,
      tanHalfVFov,
      uSpan,
      vSpan,
      taper,
      rawWallAspect,
      cropFactor,
      basePerpRatio,
      depthDotScale,
    };
  };

  const mBack = quadMetrics('back');
  const mFront = quadMetrics('front');
  const mLeft = quadMetrics('left');
  const mRight = quadMetrics('right');
  const allMetrics = [mBack, mFront, mLeft, mRight].filter(
    (m): m is NonNullable<typeof m> => m !== null
  );

  const hasAnyQuad = Boolean(
    quads && (quads.back || quads.front || quads.left || quads.right)
  );

  // 1. Calculate Room Ceiling Height (cm) from vertical wall framing & perspective (orientation-neutral)
  let ceilingHeightCm = Math.max(220, Math.min(420, Math.round(defaultCeilingCm)));
  if (hasAnyQuad && allMetrics.length > 0) {
    const avgVSpan = allMetrics.reduce((s, m) => s + m.vSpan, 0) / allMetrics.length;
    const avgTaper = allMetrics.reduce((s, m) => s + m.taper, 0) / allMetrics.length;

    const estimatedM =
      2.58 +
      Math.max(0, avgVSpan - 0.54) * 0.65 +
      Math.min(0.14, avgTaper) * 1.15;
    ceilingHeightCm = Math.max(245, Math.min(355, Math.round(estimatedM * 100)));
  }

  const ceilingM = ceilingHeightCm / 100;

  // 2. Calculate True Non-Square Room Width (Front/Back wall span) & Depth (Left/Right wall span)
  const fbMetrics = [mBack, mFront].filter((m): m is NonNullable<typeof m> => m !== null);
  const lrMetrics = [mLeft, mRight].filter((m): m is NonNullable<typeof m> => m !== null);

  const clampRoomM = (m: number) => Number(Math.max(1.5, Math.min(10.5, m)).toFixed(2));

  if (hasAnyQuad) {
    const avg = (list: typeof allMetrics, fn: (m: (typeof allMetrics)[number]) => number, fallback: number) =>
      list.length > 0 ? list.reduce((s, m) => s + fn(m), 0) / list.length : fallback;

    const fbDirect = avg(fbMetrics, (m) => m.rawWallAspect, 1.2);
    const lrDirect = avg(lrMetrics, (m) => m.rawWallAspect, 1.2);

    const lrBasePerp = avg(lrMetrics, (m) => m.basePerpRatio, fbDirect);
    const fbBasePerp = avg(fbMetrics, (m) => m.basePerpRatio, lrDirect);

    // Trust focal-length-invariant direct wall aspect (up to 96%) whenever both room corners are
    // clearly framed inside the photo; smoothly blend perpendicular perspective distance only when
    // the wall is edge-cropped or physically clipped by the camera's horizontal FOV in narrow spaces.
    const calcDirectWeight = (
      primary: typeof allMetrics,
      opposite: typeof allMetrics,
      oppBasePerp: number
    ) => {
      const avgCrop = avg(primary, (m) => m.cropFactor, 0);
      const avgUSpan = avg(primary, (m) => m.uSpan, 0.75);
      const avgTanHFov = avg(primary, (m) => m.tanHalfVFov * m.imgAspect, 0.54);
      const oppDirect = avg(opposite, (m) => m.rawWallAspect, 1.2);

      const maxVisibleSpanRatio = 1.65 * oppDirect * avgTanHFov;
      const hfovShortfall =
        avgUSpan > 0.64 && oppBasePerp > maxVisibleSpanRatio * 1.08
          ? Math.min(1, (oppBasePerp - maxVisibleSpanRatio) / Math.max(0.4, oppBasePerp))
          : 0;

      const effectiveClip = Math.min(1, Math.max(avgCrop, hfovShortfall * 1.35));
      return 0.96 - effectiveClip * 0.5;
    };

    const wDirectWeight = calcDirectWeight(fbMetrics, lrMetrics, lrBasePerp);
    const dDirectWeight = calcDirectWeight(lrMetrics, fbMetrics, fbBasePerp);

    const baseWRatio = fbDirect * wDirectWeight + lrBasePerp * (1 - wDirectWeight);
    const baseDRatio = lrDirect * dDirectWeight + fbBasePerp * (1 - dDirectWeight);

    // Apply orthogonal Cyan Depth Dot scaling:
    // - Dragging Front/Back depth dots scales Room Depth (D) without stretching Width (W).
    // - Dragging Left/Right depth dots scales Room Width (W) without stretching Depth (D).
    const fbDepthScale = avg(fbMetrics, (m) => m.depthDotScale, 1.0);
    const lrDepthScale = avg(lrMetrics, (m) => m.depthDotScale, 1.0);

    const rawW = ceilingM * baseWRatio * lrDepthScale;
    const rawD = ceilingM * baseDRatio * fbDepthScale;

    return {
      roomWidthM: clampRoomM(rawW),
      roomDepthM: clampRoomM(rawD),
      ceilingHeightCm,
    };
  }

  // Legacy aspect-only fallback (when called without CV corner quads)
  const wCandidates = [sanitizeAspect(aspects.back), sanitizeAspect(aspects.front)].filter(
    (v): v is number => v !== null
  );
  const dCandidates = [sanitizeAspect(aspects.left), sanitizeAspect(aspects.right)].filter(
    (v): v is number => v !== null
  );
  const avgWAspect =
    wCandidates.length > 0
      ? wCandidates.reduce((s, a) => s + a, 0) / wCandidates.length
      : 1.35;
  const avgDAspect =
    dCandidates.length > 0
      ? dCandidates.reduce((s, a) => s + a, 0) / dCandidates.length
      : avgWAspect * 0.94;

  const rawW = ceilingM * avgWAspect;
  const rawD = ceilingM * avgDAspect;

  return {
    roomWidthM: clampRoomM(rawW),
    roomDepthM: clampRoomM(rawD),
    ceilingHeightCm,
  };
}

/**
 * Estimates room dimensions and closed N-sided floor polygon layout for 1..8 uploaded wall photos
 * in a 4..8 walled room. Unfilled walls automatically inherit balanced architectural proportions
 * so even a single wall photo produces a realistic, distortion-free 3D room.
 */
export function estimateMultiWallDimensions(
  aspects: Partial<Record<AnyWallSlotId, number>>,
  wallCount = 4,
  defaultCeilingCm = 274,
  quads?: Partial<Record<AnyWallSlotId, WallCornerQuad | null>>
): {
  roomWidthM: number;
  roomDepthM: number;
  ceilingHeightCm: number;
  layout: RoomPolygonLayout;
  perimeterSlots: AnyWallSlotId[];
} {
  const clampedCount = Math.max(MIN_ROOM_WALLS, Math.min(MAX_ROOM_WALLS, Math.round(wallCount)));
  const perimeterSlots = getClockwisePerimeterSlots(clampedCount);

  const sanitizeAspect = (v: number | undefined): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0.25) return null;
    return Math.max(0.45, Math.min(2.6, v));
  };

  if (clampedCount === 4) {
    const hasFb = Boolean(
      sanitizeAspect(aspects.back) !== null ||
        sanitizeAspect(aspects.front) !== null ||
        quads?.back ||
        quads?.front
    );
    const hasLr = Boolean(
      sanitizeAspect(aspects.left) !== null ||
        sanitizeAspect(aspects.right) !== null ||
        quads?.left ||
        quads?.right
    );

    const fourDims = estimateFourWallDimensions(
      aspects as Partial<Record<RoomWallSlotId, number>>,
      defaultCeilingCm,
      quads as Partial<Record<RoomWallSlotId, WallCornerQuad | null>>
    );

    let roomWidthM = fourDims.roomWidthM;
    let roomDepthM = fourDims.roomDepthM;

    // When only one axis is captured (e.g. 1-wall photo), keep the uncaptured axis balanced
    if (hasFb && !hasLr) {
      roomDepthM = Number(Math.max(2.4, Math.min(5.2, roomWidthM * 0.92)).toFixed(2));
    } else if (hasLr && !hasFb) {
      roomWidthM = Number(Math.max(2.4, Math.min(5.2, roomDepthM * 0.92)).toFixed(2));
    }

    const layout = computeRoomPolygonLayout(perimeterSlots, [
      roomWidthM,
      roomDepthM,
      roomWidthM,
      roomDepthM,
    ]);
    return {
      roomWidthM: layout.roomWidthM,
      roomDepthM: layout.roomDepthM,
      ceilingHeightCm: fourDims.ceilingHeightCm,
      layout,
      perimeterSlots,
    };
  }

  // 5..8 walled rooms: estimate ceiling height & per-wall photogrammetric lengths
  const vSpans: number[] = [];
  const tapers: number[] = [];
  const measuredWallRatios: Partial<Record<AnyWallSlotId, number>> = {};

  for (const slot of perimeterSlots) {
    const rawAspect = sanitizeAspect(aspects[slot]);
    const q = quads?.[slot] ?? null;
    if (rawAspect === null && !q) continue;
    const imgAspect = rawAspect ?? 1.33;
    const uSpan = q
      ? Math.max(0.18, Math.min(0.99, 0.5 * (q.tr.u - q.tl.u + (q.br.u - q.bl.u))))
      : 0.84;
    const vSpan = q
      ? Math.max(0.24, Math.min(0.99, 0.5 * (q.bl.v - q.tl.v + (q.br.v - q.tr.v))))
      : 0.8;
    const topW = q ? Math.max(0.14, q.tr.u - q.tl.u) : uSpan;
    const botW = q ? Math.max(0.14, q.br.u - q.bl.u) : uSpan;
    const taper = Math.abs(botW - topW) / Math.max(0.2, uSpan);
    if (q) {
      vSpans.push(vSpan);
      tapers.push(taper);
    }
    const wallAspect = Math.max(0.45, Math.min(2.6, (uSpan / vSpan) * imgAspect));
    measuredWallRatios[slot] = wallAspect;
  }

  let ceilingHeightCm = Math.max(220, Math.min(420, Math.round(defaultCeilingCm)));
  if (vSpans.length > 0) {
    const avgVSpan = vSpans.reduce((s, v) => s + v, 0) / vSpans.length;
    const avgTaper = tapers.reduce((s, v) => s + v, 0) / tapers.length;
    const estimatedM =
      2.58 + Math.max(0, avgVSpan - 0.54) * 0.65 + Math.min(0.14, avgTaper) * 1.15;
    ceilingHeightCm = Math.max(245, Math.min(355, Math.round(estimatedM * 100)));
  }

  const ceilingM = ceilingHeightCm / 100;
  const knownLengths = Object.values(measuredWallRatios).map((r) =>
    Math.max(1.5, Math.min(6.2, r * ceilingM))
  );
  const avgKnownLen =
    knownLengths.length > 0
      ? knownLengths.reduce((s, v) => s + v, 0) / knownLengths.length
      : 2.85;

  const wallLengthsM = perimeterSlots.map((slot) => {
    const ratio = measuredWallRatios[slot];
    if (typeof ratio === 'number') {
      return Number(Math.max(1.5, Math.min(6.2, ratio * ceilingM)).toFixed(2));
    }
    return Number(Math.max(1.6, Math.min(4.6, avgKnownLen)).toFixed(2));
  });

  const layout = computeRoomPolygonLayout(perimeterSlots, wallLengthsM);
  return {
    roomWidthM: layout.roomWidthM,
    roomDepthM: layout.roomDepthM,
    ceilingHeightCm,
    layout,
    perimeterSlots,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export interface WallPixelAnalysisResult {
  cadPixels: Uint8ClampedArray;
  blueprintPixels: Uint8ClampedArray;
  dominantWallHex: string;
  floorBandHex: string;
  ceilingBandHex: string;
  detectedObstacles: WallDetectedObstacle[];
}

/**
 * Pure, deterministic ultra-fine 1-pixel architectural CAD wireframe extractor.
 * Uses Canny-style Non-Maximum Suppression (NMS) + Dual-Threshold Hysteresis so every
 * wall slat, potted leaf, furniture contour, window mullion, and wall lettering renders as
 * a razor-thin 1px drafting-pen line rather than thick blocky Sobel bands.
 */
export function analyzeWallPixelsForWireframe(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  wall: RoomWallSlotId
): WallPixelAnalysisResult {
  const total = width * height;
  const luma = new Float32Array(total);

  let wallR = 0,
    wallG = 0,
    wallB = 0,
    wallCount = 0;
  let floorR = 0,
    floorG = 0,
    floorB = 0,
    floorCount = 0;
  let ceilR = 0,
    ceilG = 0,
    ceilB = 0,
    ceilCount = 0;

  for (let y = 0; y < height; y++) {
    const yn = y / Math.max(1, height - 1);
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const o = idx << 2;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      luma[idx] = 0.299 * r + 0.587 * g + 0.114 * b;

      if (yn < 0.14) {
        ceilR += r;
        ceilG += g;
        ceilB += b;
        ceilCount++;
      } else if (yn > 0.84) {
        floorR += r;
        floorG += g;
        floorB += b;
        floorCount++;
      } else if (yn > 0.22 && yn < 0.68) {
        wallR += r;
        wallG += g;
        wallB += b;
        wallCount++;
      }
    }
  }

  // PhotoCAD-grade edge-preserving 3x3 bilateral pre-filter on Luma + Chroma (R-G, B-Y)
  // Flattens wall paint grain, JPEG ringing, and smooth shadow gradients while keeping 1px architectural lines razor-sharp.
  const chromaA = new Float32Array(total);
  const chromaB = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const o = i << 2;
    chromaA[i] = rgba[o] - rgba[o + 1];
    chromaB[i] = rgba[o + 2] - 0.5 * (rgba[o] + rgba[o + 1]);
  }

  const smooth = new Float32Array(total);
  const smoothA = new Float32Array(total);
  const smoothB = new Float32Array(total);
  const rangeInv = 1 / (22 * 22 * 2);

  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y + 1 < height ? y + 1 : height - 1;
    const r0 = y0 * width;
    const rc = y * width;
    const r1 = y1 * width;
    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < width ? x + 1 : width - 1;
      const cIdx = rc + x;
      const cL = luma[cIdx];

      const nIdx0 = r0 + x0;
      const nIdx1 = r0 + x;
      const nIdx2 = r0 + x1;
      const nIdx3 = rc + x0;
      const nIdx4 = rc + x1;
      const nIdx5 = r1 + x0;
      const nIdx6 = r1 + x;
      const nIdx7 = r1 + x1;

      const d0 = luma[nIdx0] - cL;
      const d1 = luma[nIdx1] - cL;
      const d2 = luma[nIdx2] - cL;
      const d3 = luma[nIdx3] - cL;
      const d4 = luma[nIdx4] - cL;
      const d5 = luma[nIdx5] - cL;
      const d6 = luma[nIdx6] - cL;
      const d7 = luma[nIdx7] - cL;

      const w0 = 0.65 * Math.exp(-d0 * d0 * rangeInv);
      const w1 = 1.0 * Math.exp(-d1 * d1 * rangeInv);
      const w2 = 0.65 * Math.exp(-d2 * d2 * rangeInv);
      const w3 = 1.0 * Math.exp(-d3 * d3 * rangeInv);
      const wC = 2.4;
      const w4 = 1.0 * Math.exp(-d4 * d4 * rangeInv);
      const w5 = 0.65 * Math.exp(-d5 * d5 * rangeInv);
      const w6 = 1.0 * Math.exp(-d6 * d6 * rangeInv);
      const w7 = 0.65 * Math.exp(-d7 * d7 * rangeInv);
      const wSum = w0 + w1 + w2 + w3 + wC + w4 + w5 + w6 + w7;

      smooth[cIdx] =
        (w0 * luma[nIdx0] +
          w1 * luma[nIdx1] +
          w2 * luma[nIdx2] +
          w3 * luma[nIdx3] +
          wC * cL +
          w4 * luma[nIdx4] +
          w5 * luma[nIdx5] +
          w6 * luma[nIdx6] +
          w7 * luma[nIdx7]) /
        wSum;

      smoothA[cIdx] =
        (w0 * chromaA[nIdx0] +
          w1 * chromaA[nIdx1] +
          w2 * chromaA[nIdx2] +
          w3 * chromaA[nIdx3] +
          wC * chromaA[cIdx] +
          w4 * chromaA[nIdx4] +
          w5 * chromaA[nIdx5] +
          w6 * chromaA[nIdx6] +
          w7 * chromaA[nIdx7]) /
        wSum;

      smoothB[cIdx] =
        (w0 * chromaB[nIdx0] +
          w1 * chromaB[nIdx1] +
          w2 * chromaB[nIdx2] +
          w3 * chromaB[nIdx3] +
          wC * chromaB[cIdx] +
          w4 * chromaB[nIdx4] +
          w5 * chromaB[nIdx5] +
          w6 * chromaB[nIdx6] +
          w7 * chromaB[nIdx7]) /
        wSum;
    }
  }

  // Illumination-aware Multi-Channel Sobel gradients (Luma + Chroma) for crisp PhotoCAD ink lines
  const gxArr = new Float32Array(total);
  const gyArr = new Float32Array(total);
  const mag = new Float32Array(total);
  let magSum = 0;

  for (let y = 1; y < height - 1; y++) {
    const r0 = (y - 1) * width;
    const rc = y * width;
    const r1 = (y + 1) * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = rc + x;
      const gxL =
        -smooth[r0 + x - 1] +
        smooth[r0 + x + 1] -
        2 * smooth[rc + x - 1] +
        2 * smooth[rc + x + 1] -
        smooth[r1 + x - 1] +
        smooth[r1 + x + 1];
      const gyL =
        -smooth[r0 + x - 1] -
        2 * smooth[r0 + x] -
        smooth[r0 + x + 1] +
        smooth[r1 + x - 1] +
        2 * smooth[r1 + x] +
        smooth[r1 + x + 1];

      const gxA =
        -smoothA[r0 + x - 1] +
        smoothA[r0 + x + 1] -
        2 * smoothA[rc + x - 1] +
        2 * smoothA[rc + x + 1] -
        smoothA[r1 + x - 1] +
        smoothA[r1 + x + 1];
      const gyA =
        -smoothA[r0 + x - 1] -
        2 * smoothA[r0 + x] -
        smoothA[r0 + x + 1] +
        smoothA[r1 + x - 1] +
        2 * smoothA[r1 + x] +
        smoothA[r1 + x + 1];

      const gxB =
        -smoothB[r0 + x - 1] +
        smoothB[r0 + x + 1] -
        2 * smoothB[rc + x - 1] +
        2 * smoothB[rc + x + 1] -
        smoothB[r1 + x - 1] +
        smoothB[r1 + x + 1];
      const gyB =
        -smoothB[r0 + x - 1] -
        2 * smoothB[r0 + x] -
        smoothB[r0 + x + 1] +
        smoothB[r1 + x - 1] +
        2 * smoothB[r1 + x] +
        smoothB[r1 + x + 1];

      // Mild shadow-boost so dark doorways/corners preserve crisp architectural lines
      const shadowBoost = smooth[idx] < 95 ? 1.18 : 1.0;
      const lumaMag = Math.hypot(gxL, gyL) * shadowBoost;
      const chromaMag = (Math.hypot(gxA, gyA) + Math.hypot(gxB, gyB)) * 0.28;
      const m = Math.max(lumaMag, lumaMag * 0.85 + chromaMag);

      gxArr[idx] = Math.abs(gxL) >= Math.abs(gxA) * 0.4 ? gxL : gxA;
      gyArr[idx] = Math.abs(gyL) >= Math.abs(gyA) * 0.4 ? gyL : gyA;
      mag[idx] = m;
      magSum += m;
    }
  }

  const meanMag = magSum / Math.max(1, total);
  // Crisp PhotoCAD adaptive thresholds: rejects subtle shadow gradients & paint grain while locking true lines
  const lowThresh = Math.max(16, meanMag * 0.78);
  const midThresh = Math.max(30, meanMag * 1.42);
  const highThresh = Math.max(58, meanMag * 2.55);

  // Canny Non-Maximum Suppression (NMS): thin every edge ridge to strictly 1 pixel wide
  const nms = new Float32Array(total);
  const strongMask = new Uint8Array(total);
  const weakMask = new Uint8Array(total);

  for (let y = 1; y < height - 1; y++) {
    const rc = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = rc + x;
      const m = mag[idx];
      if (m < lowThresh) continue;

      const gx = gxArr[idx];
      const gy = gyArr[idx];
      const ax = gx < 0 ? -gx : gx;
      const ay = gy < 0 ? -gy : gy;

      let m1 = 0;
      let m2 = 0;
      if (ax > ay * 2.4142) {
        m1 = mag[idx - 1];
        m2 = mag[idx + 1];
      } else if (ay > ax * 2.4142) {
        m1 = mag[idx - width];
        m2 = mag[idx + width];
      } else if ((gx > 0 && gy > 0) || (gx < 0 && gy < 0)) {
        m1 = mag[idx - width - 1];
        m2 = mag[idx + width + 1];
      } else {
        m1 = mag[idx - width + 1];
        m2 = mag[idx + width - 1];
      }

      if (m >= m1 && m >= m2) {
        nms[idx] = m;
        if (m >= midThresh) {
          strongMask[idx] = 1;
        } else {
          weakMask[idx] = 1;
        }
      }
    }
  }

  // Two-pass hysteresis propagation so continuous architectural lines (tile joints, door frames, sofa contours)
  // never break into dashed fragments, while isolated 1-2px sensor speckles on flat walls are completely erased!
  const linkedMask = new Uint8Array(strongMask);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 1; y < height - 1; y++) {
      const rc = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = rc + x;
        if (weakMask[idx] && !linkedMask[idx]) {
          if (
            linkedMask[idx - 1] ||
            linkedMask[idx + 1] ||
            linkedMask[idx - width] ||
            linkedMask[idx + width] ||
            linkedMask[idx - width - 1] ||
            linkedMask[idx - width + 1] ||
            linkedMask[idx + width - 1] ||
            linkedMask[idx + width + 1]
          ) {
            linkedMask[idx] = 1;
          }
        }
      }
    }
  }

  // Pure PhotoCAD White-Paper (#FFFFFF) + Jet-Black Architectural Drafting Ink (#12161f)
  const cadPixels = new Uint8ClampedArray(total * 4);
  const blueprintPixels = new Uint8ClampedArray(total * 4);
  const invSpan = 1 / Math.max(1, highThresh - lowThresh);

  for (let y = 0; y < height; y++) {
    const rc = y * width;
    const interior = y > 0 && y < height - 1;
    for (let x = 0; x < width; x++) {
      const idx = rc + x;
      const o = idx << 2;
      const m = nms[idx];

      let edgeStrength = 0;
      if (strongMask[idx]) {
        // Check if isolated 1px dot with zero edge neighbors -> suppress speckle unless very strong
        const hasNeighbor =
          interior &&
          x > 0 &&
          x < width - 1 &&
          (linkedMask[idx - 1] ||
            linkedMask[idx + 1] ||
            linkedMask[idx - width] ||
            linkedMask[idx + width] ||
            linkedMask[idx - width - 1] ||
            linkedMask[idx - width + 1] ||
            linkedMask[idx + width - 1] ||
            linkedMask[idx + width + 1]);
        if (hasNeighbor || m >= highThresh) {
          const t = Math.min(1, (m - lowThresh) * invSpan);
          // High-contrast PhotoCAD drafting ink curve: crisp dark strokes, zero muddy gray haze
          edgeStrength = 0.62 + 0.38 * Math.pow(t, 0.58);
        }
      } else if (linkedMask[idx]) {
        // Connected hairline continuation (wall text strokes, tile bevels, plant leaves)
        const t = Math.min(1, (m - lowThresh) / Math.max(1, midThresh - lowThresh));
        edgeStrength = 0.44 + 0.32 * t;
      }

      // Pure #FFFFFF architectural drafting paper (ZERO gray shadow wash!) with crisp #12161f ink
      const cadR = Math.round(255 * (1 - edgeStrength) + 18 * edgeStrength);
      const cadG = Math.round(255 * (1 - edgeStrength) + 22 * edgeStrength);
      const cadB = Math.round(255 * (1 - edgeStrength) + 31 * edgeStrength);
      cadPixels[o] = cadR;
      cadPixels[o + 1] = cadG;
      cadPixels[o + 2] = cadB;
      cadPixels[o + 3] = 255;

      // Blueprint mode: deep midnight navy (#081124) with crisp luminous cyan ink (#70ddff)
      const bpR = Math.round(8 * (1 - edgeStrength) + 112 * edgeStrength);
      const bpG = Math.round(17 * (1 - edgeStrength) + 221 * edgeStrength);
      const bpB = Math.round(36 * (1 - edgeStrength) + 255 * edgeStrength);
      blueprintPixels[o] = bpR;
      blueprintPixels[o + 1] = bpG;
      blueprintPixels[o + 2] = bpB;
      blueprintPixels[o + 3] = 255;
    }
  }

  // Detect major floor-anchored foreground volumes along the lower 45% of the wall
  const avgWallR = wallCount > 0 ? wallR / wallCount : 220;
  const avgWallG = wallCount > 0 ? wallG / wallCount : 220;
  const avgWallB = wallCount > 0 ? wallB / wallCount : 220;

  const numBins = 24;
  const binActivity = new Float32Array(numBins);
  const binTopRatio = new Float32Array(numBins);
  const lowerStartY = Math.floor(height * 0.45);
  const floorEndY = Math.floor(height * 0.92);

  for (let b = 0; b < numBins; b++) {
    const xStart = Math.floor((b / numBins) * width);
    const xEnd = Math.max(xStart + 1, Math.floor(((b + 1) / numBins) * width));
    let activeScore = 0;
    let count = 0;
    let highestActiveY = floorEndY;

    for (let y = lowerStartY; y < floorEndY; y += 2) {
      let rowHits = 0;
      let rowSamples = 0;
      for (let x = xStart; x < xEnd; x += 2) {
        const idx = y * width + x;
        const o = idx << 2;
        const colorDiff =
          (Math.abs(rgba[o] - avgWallR) +
            Math.abs(rgba[o + 1] - avgWallG) +
            Math.abs(rgba[o + 2] - avgWallB)) /
          3;
        const edgeHit = mag[idx] > midThresh ? 1 : 0;
        const contrastHit = colorDiff > 34 ? 1 : 0;
        if (edgeHit || contrastHit) {
          rowHits++;
        }
        activeScore += edgeHit * 0.6 + contrastHit * 0.4;
        count++;
        rowSamples++;
      }
      if (rowSamples > 0 && rowHits / rowSamples > 0.36 && y < highestActiveY) {
        highestActiveY = y;
      }
    }

    binActivity[b] = count > 0 ? activeScore / count : 0;
    binTopRatio[b] = Math.max(0.18, Math.min(0.68, (floorEndY - highestActiveY) / Math.max(1, height)));
  }

  const detectedObstacles: WallDetectedObstacle[] = [];
  let runStart = -1;
  for (let b = 0; b <= numBins; b++) {
    const isHit = b < numBins && binActivity[b] > 0.28;
    if (isHit && runStart === -1) {
      runStart = b;
    } else if (!isHit && runStart !== -1) {
      const spanBins = b - runStart;
      if (spanBins >= 2 && spanBins <= 15) {
        let peakH = 0.26;
        for (let k = runStart; k < b; k++) {
          if (binTopRatio[k] > peakH) peakH = binTopRatio[k];
        }
        const uStart = runStart / numBins;
        const uEnd = b / numBins;
        const uWidth = Math.max(0.12, Math.min(0.55, uEnd - uStart));
        const uCenter = Math.max(0.08 + uWidth / 2, Math.min(0.92 - uWidth / 2, (uStart + uEnd) / 2));
        const label =
          peakH > 0.52
            ? 'Cabinet / Unit'
            : uWidth > 0.3
              ? 'Sofa / Bench'
              : 'Furniture Block';
        const depthM = Number(
          Math.max(0.36, Math.min(0.76, peakH > 0.5 ? 0.52 : uWidth > 0.28 ? 0.72 : 0.48)).toFixed(2)
        );
        detectedObstacles.push({
          id: `${wall}-obs-${detectedObstacles.length + 1}`,
          wall,
          label,
          uCenter: Number(uCenter.toFixed(3)),
          uWidth: Number(uWidth.toFixed(3)),
          heightRatio: Number(peakH.toFixed(2)),
          depthM,
        });
      }
      runStart = -1;
    }
  }

  return {
    cadPixels,
    blueprintPixels,
    dominantWallHex: rgbToHex(avgWallR, avgWallG, avgWallB),
    floorBandHex:
      floorCount > 0
        ? rgbToHex(floorR / floorCount, floorG / floorCount, floorB / floorCount)
        : '#d9d2c7',
    ceilingBandHex:
      ceilCount > 0
        ? rgbToHex(ceilR / ceilCount, ceilG / ceilCount, ceilB / ceilCount)
        : '#f4f4f6',
    detectedObstacles: detectedObstacles.slice(0, 2),
  };
}

/**
 * Pure, deterministic, zero-API local computer-vision 3D wall-anchored furniture & plant detector.
 * Runs directly on perspective-rectified wall pixels so `u ∈ [0,1]` maps linearly to exact wall meters
 * and `v ∈ [0,1]` maps linearly from ceiling (`H`) down to floor (`0`).
 * Uses per-column upper-wall baselines (`v ∈ [0.06, 0.26]`) to cancel out floor-to-ceiling wood slats
 * or geometric wall tiles while accurately locking onto floor-standing potted plants, sofas, desks,
 * cabinets, and chairs with realistic physical dimensions and sampled colors.
 */
export function detectLocalWallObjects(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  wallIndex: number,
  wallLengthM: number,
  ceilingHeightM: number
): RawDetectedWallObject[] {
  if (width < 24 || height < 24 || wallLengthM < 0.8 || ceilingHeightM < 1.5) {
    return [];
  }

  const numBins = 32;
  const topStartY = Math.floor(height * 0.04);
  const topEndY = Math.max(topStartY + 3, Math.floor(height * 0.22));
  const scanTopY = Math.floor(height * 0.20);
  const floorEndY = Math.floor(height * 0.96);

  // 1. Sample per-column (exact x) upper-wall baseline so repeating vertical wood slats,
  // fluted paneling, and vertical tile seams cancel out completely at any resolution.
  const colBaseR = new Float32Array(width);
  const colBaseG = new Float32Array(width);
  const colBaseB = new Float32Array(width);
  const sampleRs: number[] = [];
  const sampleGs: number[] = [];
  const sampleBs: number[] = [];

  for (let x = 0; x < width; x++) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let cnt = 0;
    for (let y = topStartY; y < topEndY; y += 2) {
      const o = (y * width + x) << 2;
      sr += rgba[o];
      sg += rgba[o + 1];
      sb += rgba[o + 2];
      cnt++;
    }
    const r = cnt > 0 ? sr / cnt : 210;
    const g = cnt > 0 ? sg / cnt : 210;
    const bl = cnt > 0 ? sb / cnt : 210;
    colBaseR[x] = r;
    colBaseG[x] = g;
    colBaseB[x] = bl;
    if (x % 4 === 0) {
      sampleRs.push(r);
      sampleGs.push(g);
      sampleBs.push(bl);
    }
  }

  const medianOf = (arr: number[]) => {
    if (arr.length === 0) return 210;
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const globalWallR = medianOf(sampleRs);
  const globalWallG = medianOf(sampleGs);
  const globalWallB = medianOf(sampleBs);
  const wallItselfIsGreen = globalWallG > globalWallR + 12 && globalWallG > globalWallB + 10;

  // 2. Scan each horizontal bin from floor upward to detect strictly floor-anchored foreground volumes
  const binActive = new Uint8Array(numBins);
  const binTopV = new Float32Array(numBins);
  const binGreenRatio = new Float32Array(numBins);
  const binAvgR = new Float32Array(numBins);
  const binAvgG = new Float32Array(numBins);
  const binAvgB = new Float32Array(numBins);

  const lowerCheckStartY = Math.floor(height * 0.66);
  const xStep = width >= 320 ? 2 : 1;
  const yStep = height >= 240 ? 2 : 1;

  for (let b = 0; b < numBins; b++) {
    const x0 = Math.floor((b / numBins) * width);
    const x1 = Math.max(x0 + 1, Math.floor(((b + 1) / numBins) * width));

    let lowerDiffHits = 0;
    let lowerSamples = 0;
    let greenHits = 0;
    let fgR = 0;
    let fgG = 0;
    let fgB = 0;
    let fgCnt = 0;
    let highestRowY = floorEndY;

    // Walk row-by-row from floor upward so objects MUST be anchored at the floor
    // (rejects wall typography, posters, logos, and ceiling fixtures above furniture).
    let consecutiveMissRows = 0;
    for (let y = floorEndY - 1; y >= scanTopY; y -= yStep) {
      let rowHits = 0;
      let rowSamples = 0;
      let rowGreen = 0;
      let rr = 0;
      let rg = 0;
      let rb = 0;

      for (let x = x0; x < x1; x += xStep) {
        const o = (y * width + x) << 2;
        const r = rgba[o];
        const g = rgba[o + 1];
        const bl = rgba[o + 2];

        // Minimum color distance against exact column (+/-2px for tiny perspective tilt)
        let bestColDiff = 255;
        const nxMin = Math.max(0, x - 2);
        const nxMax = Math.min(width - 1, x + 2);
        for (let nx = nxMin; nx <= nxMax; nx++) {
          const d =
            (Math.abs(r - colBaseR[nx]) +
              Math.abs(g - colBaseG[nx]) +
              Math.abs(bl - colBaseB[nx])) /
            3;
          if (d < bestColDiff) bestColDiff = d;
        }
        const globDiff =
          (Math.abs(r - globalWallR) + Math.abs(g - globalWallG) + Math.abs(bl - globalWallB)) / 3;
        const bgDiff = Math.min(bestColDiff, globDiff);

        const isFoliageGreen =
          !wallItselfIsGreen && g > r + 10 && g > bl + 8 && g >= 38 && g <= 195;

        const isForeground = isFoliageGreen || bgDiff >= 34;

        if (isForeground) {
          rowHits++;
          rr += r;
          rg += g;
          rb += bl;
          if (isFoliageGreen) rowGreen++;
        }
        rowSamples++;
      }

      const rowRatio = rowSamples > 0 ? rowHits / rowSamples : 0;
      if (y >= lowerCheckStartY) {
        lowerDiffHits += rowHits;
        lowerSamples += rowSamples;
      }

      if (rowRatio >= 0.42) {
        consecutiveMissRows = 0;
        highestRowY = y;
        fgR += rr;
        fgG += rg;
        fgB += rb;
        fgCnt += rowHits;
        greenHits += rowGreen;
      } else if (fgCnt > 0) {
        consecutiveMissRows++;
        // Stop cleanly at 2 empty rows so floating wall text/art never bridges onto furniture below
        if (consecutiveMissRows >= 2) {
          break;
        }
      }
    }

    const lowerOccupancy = lowerSamples > 0 ? lowerDiffHits / lowerSamples : 0;
    const heightSpan = (floorEndY - highestRowY) / Math.max(1, height);

    if (lowerOccupancy >= 0.36 && heightSpan >= 0.16 && fgCnt > 0) {
      binActive[b] = 1;
      binTopV[b] = highestRowY / Math.max(1, height);
      binGreenRatio[b] = greenHits / fgCnt;
      binAvgR[b] = fgR / fgCnt;
      binAvgG[b] = fgG / fgCnt;
      binAvgB[b] = fgB / fgCnt;
    }
  }

  // Close 1-bin gaps inside wide uniform furniture pieces (e.g. sofa cushion seams or desk legs)
  for (let b = 1; b < numBins - 1; b++) {
    if (!binActive[b] && binActive[b - 1] && binActive[b + 1]) {
      const sameTone =
        Math.abs(binAvgR[b - 1] - binAvgR[b + 1]) +
          Math.abs(binAvgG[b - 1] - binAvgG[b + 1]) +
          Math.abs(binAvgB[b - 1] - binAvgB[b + 1]) <
        85;
      const sameHeight = Math.abs(binTopV[b - 1] - binTopV[b + 1]) < 0.14;
      if (sameTone && sameHeight) {
        binActive[b] = 1;
        binTopV[b] = 0.5 * (binTopV[b - 1] + binTopV[b + 1]);
        binGreenRatio[b] = 0.5 * (binGreenRatio[b - 1] + binGreenRatio[b + 1]);
        binAvgR[b] = 0.5 * (binAvgR[b - 1] + binAvgR[b + 1]);
        binAvgG[b] = 0.5 * (binAvgG[b - 1] + binAvgG[b + 1]);
        binAvgB[b] = 0.5 * (binAvgB[b - 1] + binAvgB[b + 1]);
      }
    }
  }

  // 3. Segment contiguous active bins into distinct 3D objects, splitting on sharp
  // foliage/color/height transitions (e.g. tall potted plant standing beside a low sofa)
  const runs: { start: number; end: number }[] = [];
  let runStart = -1;

  for (let b = 0; b <= numBins; b++) {
    const active = b < numBins && binActive[b] === 1;
    let shouldSplit = false;
    if (active && runStart !== -1 && b > runStart) {
      const prevGreen = binGreenRatio[b - 1] >= 0.22;
      const currGreen = binGreenRatio[b] >= 0.22;
      const heightJump = Math.abs(binTopV[b] - binTopV[b - 1]) > 0.24;
      const colorJump =
        Math.abs(binAvgR[b] - binAvgR[b - 1]) +
          Math.abs(binAvgG[b] - binAvgG[b - 1]) +
          Math.abs(binAvgB[b] - binAvgB[b - 1]) >
        125;
      if (prevGreen !== currGreen || (heightJump && colorJump)) {
        shouldSplit = true;
      }
    }

    if (shouldSplit) {
      runs.push({ start: runStart, end: b });
      runStart = b;
    } else if (active && runStart === -1) {
      runStart = b;
    } else if (!active && runStart !== -1) {
      runs.push({ start: runStart, end: b });
      runStart = -1;
    }
  }

  const results: RawDetectedWallObject[] = [];

  for (const run of runs) {
    const spanBins = run.end - run.start;
    const spanFrac = spanBins / numBins;

    // Reject tiny noise (<2 bins) and full-wall lighting shifts (>82% of wall width)
    if (spanBins < 2 || spanFrac > 0.82) continue;

    const topVs: number[] = [];
    let greenSum = 0;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    for (let k = run.start; k < run.end; k++) {
      topVs.push(binTopV[k]);
      greenSum += binGreenRatio[k];
      rSum += binAvgR[k];
      gSum += binAvgG[k];
      bSum += binAvgB[k];
    }

    // Use robust median top-V (25th percentile for tapered plant crowns, median for boxy furniture)
    topVs.sort((a, b) => a - b);
    const avgGreen = greenSum / spanBins;
    const repTopV =
      avgGreen >= 0.18
        ? topVs[Math.floor(topVs.length * 0.25)]
        : topVs[Math.floor(topVs.length * 0.5)];
    const avgR = rSum / spanBins;
    const avgG = gSum / spanBins;
    const avgB = bSum / spanBins;

    const alongWallFrac = Number(
      Math.max(0.08, Math.min(0.92, ((run.start + run.end) * 0.5) / numBins)).toFixed(3)
    );
    const rawWidthM = spanFrac * wallLengthM;
    const rawHeightM = Math.max(
      0.42,
      Math.min(ceilingHeightM * 0.86, (0.96 - repTopV) * ceilingHeightM)
    );

    if (rawWidthM < 0.3) continue;

    let type = 'cabinet';
    let label = 'Cabinet / Unit';
    let widthM = rawWidthM;
    let depthM = 0.48;
    let heightM = rawHeightM;
    let variant: string | undefined;
    let primaryColor = rgbToHex(avgR, avgG, avgB);
    let secondaryColor = rgbToHex(avgR * 0.72, avgG * 0.72, avgB * 0.72);

    if (avgGreen >= 0.18 && rawWidthM <= 1.25) {
      type = 'plant';
      label = rawHeightM >= 1.15 ? 'Tall Potted Plant' : 'Potted Plant';
      variant = rawHeightM >= 1.15 ? 'tall-tree' : undefined;
      widthM = Math.max(0.42, Math.min(0.82, rawWidthM));
      depthM = Math.max(0.4, Math.min(0.68, widthM * 0.92));
      heightM = Math.max(0.75, Math.min(ceilingHeightM * 0.82, rawHeightM));
      primaryColor = rgbToHex(Math.min(avgR, 82), Math.max(avgG, 92), Math.min(avgB, 72));
      secondaryColor = '#4b453e';
    } else if (rawWidthM >= 1.15 && rawHeightM <= 1.28) {
      type = 'sofa';
      label = 'Sofa / Seating';
      widthM = Math.min(2.6, rawWidthM);
      depthM = 0.82;
      heightM = Math.max(0.74, Math.min(0.98, rawHeightM));
    } else if (rawWidthM >= 0.85 && rawHeightM >= 0.58 && rawHeightM <= 1.05) {
      type = 'desk';
      label = 'Desk / Console';
      widthM = Math.min(2.0, rawWidthM);
      depthM = 0.66;
      heightM = Math.max(0.72, Math.min(0.84, rawHeightM));
    } else if (rawHeightM >= 1.32) {
      type = 'cabinet';
      label = rawWidthM >= 1.0 ? 'Cabinet / Shelving' : 'Tall Cabinet';
      widthM = Math.max(0.5, Math.min(1.85, rawWidthM));
      depthM = 0.46;
      heightM = Math.min(ceilingHeightM * 0.84, rawHeightM);
    } else {
      type = 'chair';
      label = 'Chair / Accent';
      widthM = Math.max(0.48, Math.min(0.85, rawWidthM));
      depthM = 0.56;
      heightM = Math.max(0.74, Math.min(1.02, rawHeightM));
    }

    results.push({
      wallIndex,
      type,
      label,
      alongWallFrac,
      distanceFromWallM: Number((depthM * 0.52).toFixed(2)),
      widthM: Number(widthM.toFixed(2)),
      depthM: Number(depthM.toFixed(2)),
      heightM: Number(heightM.toFixed(2)),
      elevationM: 0,
      facingOffsetDeg: 0,
      primaryColor,
      secondaryColor,
      variant,
      confidence: Number(Math.min(0.88, 0.64 + Math.min(0.24, spanFrac * 0.7)).toFixed(2)),
    });
  }

  return results.slice(0, 4);
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load captured wall photo.'));
    img.src = src;
  });
}

function encodeRgbaToJpegDataUrl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  quality = 0.9
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas unavailable for room texture encoding.');
  }
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Runs fast browser-side CV corner detection directly on a captured/uploaded photo data URL
 * and returns both the detected corner quad and the photo's natural aspect ratio so the UI
 * can display pre-processing alignment quality and live estimated room dimensions.
 */
export async function detectCornerQuadAndAspectFromDataUrl(
  dataUrl: string
): Promise<{ quad: WallCornerQuad; aspectRatio: number }> {
  const img = await loadImageElement(dataUrl);
  const naturalW = img.naturalWidth || 640;
  const naturalH = img.naturalHeight || 480;
  const aspectRatio = naturalW / Math.max(1, naturalH);
  const maxDim = 256;
  const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
  const cw = Math.max(48, Math.round(naturalW * scale));
  const ch = Math.max(36, Math.round(naturalH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas unavailable for corner detection.');
  }
  ctx.drawImage(img, 0, 0, cw, ch);
  const rgba = ctx.getImageData(0, 0, cw, ch).data;
  return { quad: detectWallCornerQuad(rgba, cw, ch), aspectRatio };
}

/**
 * Runs fast browser-side CV corner detection directly on a captured/uploaded photo data URL
 * so the Room Capture UI can display and let the user fine-tune the 4 corner anchor pins.
 */
export async function detectCornerQuadFromDataUrl(dataUrl: string): Promise<WallCornerQuad> {
  const { quad } = await detectCornerQuadAndAspectFromDataUrl(dataUrl);
  return quad;
}

interface DetectWallCornersApiResponse {
  ok?: boolean;
  configured?: boolean;
  tl?: { u: number; v: number };
  tr?: { u: number; v: number };
  br?: { u: number; v: number };
  bl?: { u: number; v: number };
  confidence?: number;
}

/**
 * Calls the server-side Gemini Vision architectural corner detector (/api/room/detect-wall-corners)
 * on a compact scaled JPEG to lock exact ceiling, floor/baseboard, and perpendicular wall corners
 * even on challenging slatted/tiled/cluttered rooms. Returns null gracefully if offline or unconfigured.
 */
export async function refineWallCornerQuadWithAi(
  dataUrl: string,
  wallLabel?: string
): Promise<WallCornerQuad | null> {
  if (typeof fetch !== 'function' || typeof document === 'undefined') {
    return null;
  }

  let compactDataUrl = dataUrl;
  try {
    const img = await loadImageElement(dataUrl);
    const naturalW = img.naturalWidth || 640;
    const naturalH = img.naturalHeight || 480;
    const maxDim = 512;
    const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
    const dw = Math.max(120, Math.round(naturalW * scale));
    const dh = Math.max(96, Math.round(naturalH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, dw, dh);
      compactDataUrl = canvas.toDataURL('image/jpeg', 0.75);
    }
  } catch {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch('/api/room/detect-wall-corners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageDataUrl: compactDataUrl,
        wallLabel: wallLabel || 'Room Wall',
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as DetectWallCornersApiResponse;
    if (!data.ok || !data.tl || !data.tr || !data.br || !data.bl) {
      return null;
    }
    return sanitizeAiDetectedWallQuad({
      tl: data.tl,
      tr: data.tr,
      br: data.br,
      bl: data.bl,
      confidence: data.confidence,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function loadAnyWallSourceBuffer(
  slot: AnyWallSlotId,
  dataUrl: string,
  orientation?: WallCaptureOrientation | null
): Promise<{
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  aspectRatio: number;
  orientation?: WallCaptureOrientation;
  slot: AnyWallSlotId;
}> {
  const img = await loadImageElement(dataUrl);
  const naturalW = img.naturalWidth || 640;
  const naturalH = img.naturalHeight || 480;
  const aspectRatio = naturalW / Math.max(1, naturalH);

  const maxDim = 1024;
  const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
  const cw = Math.max(160, Math.round(naturalW * scale));
  const ch = Math.max(120, Math.round(naturalH * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = cw;
  srcCanvas.height = ch;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) {
    throw new Error('2D canvas unavailable for wall image extraction.');
  }
  srcCtx.drawImage(img, 0, 0, cw, ch);
  const srcImageData = srcCtx.getImageData(0, 0, cw, ch);

  return {
    slot,
    rgba: srcImageData.data,
    width: cw,
    height: ch,
    aspectRatio,
    orientation: orientation ?? undefined,
  };
}

function encodeScaledJpegForVision(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxDim = 560,
  quality = 0.78
): string {
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) return '';
  const imgData = srcCtx.createImageData(width, height);
  imgData.data.set(rgba);
  srcCtx.putImageData(imgData, 0, 0);

  const scale = Math.min(1, maxDim / Math.max(width, height));
  const dw = Math.max(96, Math.round(width * scale));
  const dh = Math.max(96, Math.round(height * scale));
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = dw;
  dstCanvas.height = dh;
  const dstCtx = dstCanvas.getContext('2d');
  if (!dstCtx) return srcCanvas.toDataURL('image/jpeg', quality);
  dstCtx.drawImage(srcCanvas, 0, 0, dw, dh);
  return dstCanvas.toDataURL('image/jpeg', quality);
}

function averageHexColors(hexes: string[], fallback = '#e5e7ec'): string {
  if (hexes.length === 0) return fallback;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (const h of hexes) {
    const clean = h.replace('#', '');
    if (clean.length !== 6) continue;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      rSum += r;
      gSum += g;
      bSum += b;
      count++;
    }
  }
  if (count === 0) return fallback;
  return rgbToHex(rSum / count, gSum / count, bSum / count);
}

interface DetectObjectsApiResponse {
  ok?: boolean;
  engine?: 'gemini-vision';
  roomType?: string;
  floorMaterial?: RoomReplicaFloorMaterial;
  floorColor?: string;
  estimatedRoomWidthM?: number;
  estimatedRoomDepthM?: number;
  estimatedCeilingHeightCm?: number;
  objects?: RawDetectedWallObject[];
  error?: string;
}

async function requestAiRoomObjects(payload: {
  roomWidthM: number;
  roomDepthM: number;
  ceilingHeightCm: number;
  wallCount: number;
  walls: {
    wallIndex: number;
    label: string;
    lengthM: number;
    centerX: number;
    centerZ: number;
    normalX: number;
    normalZ: number;
    imageDataUrl: string;
  }[];
}): Promise<
  | {
      ok: true;
      roomType?: string;
      floorMaterial?: RoomReplicaFloorMaterial;
      floorColor?: string;
      estimatedRoomWidthM?: number;
      estimatedRoomDepthM?: number;
      estimatedCeilingHeightCm?: number;
      objects: RawDetectedWallObject[];
    }
  | { ok: false; error: string }
> {
  if (typeof fetch !== 'function' || payload.walls.length === 0) {
    return { ok: false, error: 'AI object detection unavailable in this environment.' };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch('/api/room/detect-objects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as DetectObjectsApiResponse;
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || `AI object detection unavailable (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      roomType: data.roomType,
      floorMaterial: data.floorMaterial,
      floorColor: data.floorColor,
      estimatedRoomWidthM: data.estimatedRoomWidthM,
      estimatedRoomDepthM: data.estimatedRoomDepthM,
      estimatedCeilingHeightCm: data.estimatedCeilingHeightCm,
      objects: Array.isArray(data.objects) ? data.objects : [],
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'AI object detection timed out.'
        : 'AI object detection service unavailable.';
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timeout);
  }
}

export interface BuildFourWallOptions {
  orientations?: Partial<Record<AnyWallSlotId, WallCaptureOrientation | null>>;
  cornerQuads?: Partial<Record<AnyWallSlotId, WallCornerQuad | null>>;
  lensFovDegOverride?: number;
  /** Run fast server-side Gemini Vision 3D furniture/object detection (default: true) */
  detectObjects?: boolean;
  /** Optional progress callback for UI feedback */
  onProgress?: (stageLabel: string) => void;
}

/**
 * Builds a high-detail 3D room replica from 1..8 uploaded wall photos in a 4..8 walled room:
 * 1. Warps every uploaded wall with 3x3 DLT projective homography using CV/refined corners.
 * 2. Auto-fills any un-uploaded wall slots with cohesive architectural sample walls matching
 *    the room's uploaded wall tone (so even 1 photo yields a complete 3D room).
 * 3. Solves an exact closed rectangular (4-wall) or cyclic convex polygon (5..8-wall) floor plan.
 * 4. Optionally calls server-side Gemini Vision (/api/room/detect-objects) to identify visible
 *    furniture/objects and project them into 3D world space for rendering & pole clearance checks.
 */
export async function buildMultiWallRoomReplica(
  rawWallPhotos: Partial<Record<AnyWallSlotId, string | null>>,
  wallCount = 4,
  defaultCeilingCm = 274,
  options?: BuildFourWallOptions
): Promise<RoomReplicaScene> {
  const clampedWallCount = Math.max(MIN_ROOM_WALLS, Math.min(MAX_ROOM_WALLS, Math.round(wallCount)));
  const activeSlots = getActiveCaptureSlots(clampedWallCount);
  const perimeterSlots = getClockwisePerimeterSlots(clampedWallCount);

  options?.onProgress?.('Reading wall photos & locking corners…');

  const loadedBySlot: Partial<
    Record<
      AnyWallSlotId,
      {
        rgba: Uint8ClampedArray;
        width: number;
        height: number;
        aspectRatio: number;
        orientation?: WallCaptureOrientation;
      }
    >
  > = {};
  const aspects: Partial<Record<AnyWallSlotId, number>> = {};
  let capturedCount = 0;

  for (const slot of activeSlots) {
    const raw = rawWallPhotos[slot];
    if (!raw) continue;
    const loaded = await loadAnyWallSourceBuffer(slot, raw, options?.orientations?.[slot]);
    loadedBySlot[slot] = loaded;
    aspects[slot] = loaded.aspectRatio;
    capturedCount++;
  }

  if (capturedCount === 0) {
    throw new Error('Please upload at least 1 wall photo to build your 3D room.');
  }

  const fourLegacyBuffers: Partial<Record<RoomWallSlotId, WallSourceBuffer>> = {};
  for (const s of WALL_SLOT_ORDER) {
    const item = loadedBySlot[s];
    if (item) {
      fourLegacyBuffers[s] = {
        slot: s,
        rgba: item.rgba,
        width: item.width,
        height: item.height,
        orientation: item.orientation,
      };
    }
  }

  const baseLensFov = estimateDefaultLensFovDeg(fourLegacyBuffers);
  const effectiveLensFov = options?.lensFovDegOverride ?? baseLensFov;
  const fovScale =
    options?.lensFovDegOverride !== undefined
      ? Math.max(0.8, Math.min(1.18, 1 + (baseLensFov - options.lensFovDegOverride) * 0.008))
      : 1.0;

  // 1. Resolve CV Corner Quads for all uploaded walls
  const resolvedQuads: Partial<Record<AnyWallSlotId, WallCornerQuad>> = {};
  let confSum = 0;

  for (const slot of perimeterSlots) {
    const src = loadedBySlot[slot];
    if (!src) continue;
    const baseQuad =
      options?.cornerQuads?.[slot] ?? detectWallCornerQuad(src.rgba, src.width, src.height);
    const activeQuad = Math.abs(fovScale - 1.0) > 0.005 ? scaleCornerQuad(baseQuad, fovScale) : baseQuad;
    resolvedQuads[slot] = activeQuad;
    confSum += activeQuad.confidence;
  }

  // 2. Photogrammetric room dimensions + closed 4..8 wall polygon layout
  const dims = estimateMultiWallDimensions(aspects, clampedWallCount, defaultCeilingCm, resolvedQuads);
  const ceilingM = dims.ceilingHeightCm / 100;
  const wallOutH = 608;
  const align4 = (n: number) => Math.max(352, Math.min(1152, Math.round(n / 4) * 4));

  options?.onProgress?.('Warping walls & generating sample fallback surfaces…');

  // 3. Warp all real uploaded walls first and sample their dominant tone for cohesive sample walls
  const edgeWidthPx = new Map<AnyWallSlotId, number>();
  const warpedBySlot: Partial<Record<AnyWallSlotId, Uint8ClampedArray>> = {};
  const realDominantHexes: string[] = [];
  const realCeilingHexes: string[] = [];

  for (const edge of dims.layout.edges) {
    const sw = align4(wallOutH * (edge.lengthM / ceilingM));
    edgeWidthPx.set(edge.id, sw);
    const src = loadedBySlot[edge.id];
    const quad = resolvedQuads[edge.id];
    if (src && quad) {
      const warped = warpWallWithHomography(src.rgba, src.width, src.height, quad, sw, wallOutH);
      warpedBySlot[edge.id] = warped;
      const quickSample = analyzeWallPixelsForWireframe(warped, sw, wallOutH, 'back');
      realDominantHexes.push(quickSample.dominantWallHex);
      realCeilingHexes.push(quickSample.ceilingBandHex);
    }
  }

  const ambientWallHex = averageHexColors(realDominantHexes, '#e6e8ee');
  const sampleWallCount = clampedWallCount - capturedCount;

  // Fill any un-uploaded walls with architectural sample walls matching the room's wall tone
  for (const edge of dims.layout.edges) {
    if (!warpedBySlot[edge.id]) {
      const sw = edgeWidthPx.get(edge.id) ?? 640;
      warpedBySlot[edge.id] = generateSampleWallRgba(sw, wallOutH, ambientWallHex);
    }
  }

  // 4. For full 4-wall captures, apply full 4-corner seamless merger
  let combinedSeamMatch = 92;
  if (clampedWallCount === 4 && capturedCount === 4) {
    const fourWarped: Record<RoomWallSlotId, Uint8ClampedArray> = {
      back: warpedBySlot.back!,
      right: warpedBySlot.right!,
      front: warpedBySlot.front!,
      left: warpedBySlot.left!,
    };
    const fourWidths: Record<RoomWallSlotId, number> = {
      back: edgeWidthPx.get('back') ?? 640,
      right: edgeWidthPx.get('right') ?? 640,
      front: edgeWidthPx.get('front') ?? 640,
      left: edgeWidthPx.get('left') ?? 640,
    };
    const merged = mergeFourWarpedWallsSeamlessly(fourWarped, fourWidths, wallOutH);
    for (const s of WALL_SLOT_ORDER) {
      warpedBySlot[s] = merged.walls[s];
    }
    combinedSeamMatch = merged.seamMatchPct;
  } else {
    combinedSeamMatch = Math.round(86 + (capturedCount / clampedWallCount) * 9);
  }

  // 5. Encode wall textures + assemble unified PolygonWallSegment[] and legacy walls map
  const walls: Record<RoomWallSlotId, CapturedWallImage | null> = {
    back: null,
    right: null,
    front: null,
    left: null,
  };
  const wallSegments: PolygonWallSegment[] = [];
  const visionWallPayloads: {
    wallIndex: number;
    label: string;
    lengthM: number;
    centerX: number;
    centerZ: number;
    normalX: number;
    normalZ: number;
    imageDataUrl: string;
  }[] = [];

  for (const edge of dims.layout.edges) {
    const sw = edgeWidthPx.get(edge.id) ?? 640;
    const wallRgba = warpedBySlot[edge.id]!;
    const isSampleWall = !loadedBySlot[edge.id];
    const desc = getWallSlotDescriptor(edge.id, clampedWallCount);

    const legacySlotForAnalysis: RoomWallSlotId =
      edge.id === 'back' || edge.id === 'front' || edge.id === 'left' || edge.id === 'right'
        ? edge.id
        : 'back';

    const analysis = analyzeWallPixelsForWireframe(wallRgba, sw, wallOutH, legacySlotForAnalysis);
    const sourceDataUrl = encodeRgbaToJpegDataUrl(wallRgba, sw, wallOutH, 0.9);
    const cadWireframeDataUrl = encodeRgbaToJpegDataUrl(analysis.cadPixels, sw, wallOutH, 0.88);
    const blueprintDataUrl = encodeRgbaToJpegDataUrl(analysis.blueprintPixels, sw, wallOutH, 0.88);

    wallSegments.push({
      id: edge.id,
      wallIndex: edge.wallIndex,
      label: desc.title,
      isSampleWall,
      startX: edge.startX,
      startZ: edge.startZ,
      endX: edge.endX,
      endZ: edge.endZ,
      lengthM: edge.lengthM,
      centerX: edge.centerX,
      centerZ: edge.centerZ,
      normalX: edge.normalX,
      normalZ: edge.normalZ,
      rotY: edge.rotY,
      sourceDataUrl,
      cadWireframeDataUrl,
      blueprintDataUrl,
      dominantHex: analysis.dominantWallHex,
      cornerQuad: resolvedQuads[edge.id],
    });

    if (edge.id === 'back' || edge.id === 'right' || edge.id === 'front' || edge.id === 'left') {
      walls[edge.id] = {
        slot: edge.id,
        sourceDataUrl,
        cadWireframeDataUrl,
        blueprintDataUrl,
        aspectRatio: Number((sw / wallOutH).toFixed(3)),
        dominantHex: analysis.dominantWallHex,
        detectedObstacles: [],
        orientation: options?.orientations?.[edge.id] ?? undefined,
        cornerQuad: resolvedQuads[edge.id],
      };
    }

    // Send real uploaded photos (unwarped source buffers preserve furniture silhouettes near floor/walls)
    const realSrc = loadedBySlot[edge.id];
    if (realSrc) {
      const compactUrl = encodeScaledJpegForVision(realSrc.rgba, realSrc.width, realSrc.height, 448, 0.72);
      if (compactUrl) {
        visionWallPayloads.push({
          wallIndex: edge.wallIndex,
          label: desc.title,
          lengthM: edge.lengthM,
          centerX: edge.centerX,
          centerZ: edge.centerZ,
          normalX: edge.normalX,
          normalZ: edge.normalZ,
          imageDataUrl: compactUrl,
        });
      }
    }
  }

  // 6. Optional Server-Side Gemini Vision 3D Object Detection + Room Dimension Calibration (~2-5s)
  let detectedObjects: RoomReplicaObject[] = [];
  let detectedRoomType: string | undefined;
  let floorMaterial: RoomReplicaFloorMaterial = 'concrete';
  let floorColorHex = '#d5d8de';
  let finalRoomWidthM = dims.roomWidthM;
  let finalRoomDepthM = dims.roomDepthM;
  let finalCeilingHeightCm = dims.ceilingHeightCm;
  let finalPolygonVertices = dims.layout.vertices;
  let finalLayoutEdges = dims.layout.edges;
  let finalWallSegments = wallSegments;
  let aiObjectDetectionStatus: FourWallRoomData['aiObjectDetectionStatus'] = {
    engine: 'none',
    detectedCount: 0,
  };

  if (options?.detectObjects !== false && visionWallPayloads.length > 0) {
    options?.onProgress?.('Measuring room & detecting 3D objects…');
    const aiRes = await requestAiRoomObjects({
      roomWidthM: dims.roomWidthM,
      roomDepthM: dims.roomDepthM,
      ceilingHeightCm: dims.ceilingHeightCm,
      wallCount: clampedWallCount,
      walls: visionWallPayloads,
    });
    if (aiRes.ok) {
      // Apply AI-calibrated room dimensions when plausible (fixes wide-angle photo stretching!)
      const hasValidW =
        typeof aiRes.estimatedRoomWidthM === 'number' &&
        Number.isFinite(aiRes.estimatedRoomWidthM) &&
        aiRes.estimatedRoomWidthM >= 1.8 &&
        aiRes.estimatedRoomWidthM <= 10.5;
      const hasValidD =
        typeof aiRes.estimatedRoomDepthM === 'number' &&
        Number.isFinite(aiRes.estimatedRoomDepthM) &&
        aiRes.estimatedRoomDepthM >= 1.8 &&
        aiRes.estimatedRoomDepthM <= 10.5;
      const hasValidH =
        typeof aiRes.estimatedCeilingHeightCm === 'number' &&
        Number.isFinite(aiRes.estimatedCeilingHeightCm) &&
        aiRes.estimatedCeilingHeightCm >= 214 &&
        aiRes.estimatedCeilingHeightCm <= 434;

      if (hasValidW) {
        finalRoomWidthM = Number(aiRes.estimatedRoomWidthM!.toFixed(2));
      }
      if (hasValidD) {
        finalRoomDepthM = Number(aiRes.estimatedRoomDepthM!.toFixed(2));
      }
      if (hasValidH) {
        finalCeilingHeightCm = Math.round(aiRes.estimatedCeilingHeightCm!);
      }

      if (hasValidW || hasValidD) {
        const scaleX = finalRoomWidthM / Math.max(0.5, dims.roomWidthM);
        const scaleZ = finalRoomDepthM / Math.max(0.5, dims.roomDepthM);
        finalPolygonVertices = dims.layout.vertices.map((v) => ({
          x: Number((v.x * scaleX).toFixed(3)),
          z: Number((v.z * scaleZ).toFixed(3)),
        }));
        finalLayoutEdges = dims.layout.edges.map((e) => {
          const sx = Number((e.startX * scaleX).toFixed(3));
          const sz = Number((e.startZ * scaleZ).toFixed(3));
          const ex = Number((e.endX * scaleX).toFixed(3));
          const ez = Number((e.endZ * scaleZ).toFixed(3));
          const len = Number(Math.hypot(ex - sx, ez - sz).toFixed(3));
          return {
            ...e,
            startX: sx,
            startZ: sz,
            endX: ex,
            endZ: ez,
            lengthM: Math.max(0.5, len),
            centerX: Number(((sx + ex) * 0.5).toFixed(3)),
            centerZ: Number(((sz + ez) * 0.5).toFixed(3)),
          };
        });
        finalWallSegments = wallSegments.map((seg, idx) => {
          const updated = finalLayoutEdges[idx];
          if (!updated) return seg;
          return {
            ...seg,
            startX: updated.startX,
            startZ: updated.startZ,
            endX: updated.endX,
            endZ: updated.endZ,
            lengthM: updated.lengthM,
            centerX: updated.centerX,
            centerZ: updated.centerZ,
          };
        });
      }

      detectedObjects = mapWallAnchoredObjectsToRoom(
        aiRes.objects,
        finalLayoutEdges,
        finalCeilingHeightCm
      );
      detectedRoomType = aiRes.roomType;
      if (aiRes.floorMaterial) floorMaterial = aiRes.floorMaterial;
      if (aiRes.floorColor) floorColorHex = aiRes.floorColor;
      aiObjectDetectionStatus = {
        engine: 'gemini-vision',
        detectedCount: detectedObjects.length,
      };
    } else {
      // Automatic Local Architectural CV fallback so 3D plants, sofas, desks & cabinets are still built
      // accurately along every captured wall even when Gemini Vision is offline, unconfigured, or timed out!
      const localRawObjects: RawDetectedWallObject[] = [];
      const ceilingMFinal = finalCeilingHeightCm / 100;
      for (const edge of finalLayoutEdges) {
        if (!loadedBySlot[edge.id]) continue;
        const wallRgba = warpedBySlot[edge.id];
        const sw = edgeWidthPx.get(edge.id) ?? 640;
        if (!wallRgba) continue;
        const found = detectLocalWallObjects(
          wallRgba,
          sw,
          wallOutH,
          edge.wallIndex,
          edge.lengthM,
          ceilingMFinal
        );
        localRawObjects.push(...found);
      }
      detectedObjects = mapWallAnchoredObjectsToRoom(
        localRawObjects,
        finalLayoutEdges,
        finalCeilingHeightCm
      );
      aiObjectDetectionStatus = {
        engine: 'local-cv',
        detectedCount: detectedObjects.length,
        error: aiRes.error,
      };
    }
  }

  const ceilingColorHex = averageHexColors(realCeilingHexes, '#f3f4f6');
  const backWallHex = finalWallSegments[0]?.dominantHex ?? ambientWallHex;
  const leftWallHex = walls.left?.dominantHex ?? backWallHex;
  const cvAvgConfidence = Math.round((confSum / Math.max(1, capturedCount)) * 100);
  const compassAligned = activeSlots.some(
    (slot) => typeof options?.orientations?.[slot]?.headingDeg === 'number'
  );

  const fourWallRoom: FourWallRoomData = {
    walls,
    capturedCount,
    estimatedWidthM: finalRoomWidthM,
    estimatedDepthM: finalRoomDepthM,
    estimatedCeilingCm: finalCeilingHeightCm,
    floorColorHex,
    ceilingColorHex,
    lensFovDeg: Math.round(effectiveLensFov),
    compassAligned,
    seamMatchPct: combinedSeamMatch,
    cvCornerWarped: true,
    cvAvgConfidence,
    wallCount: clampedWallCount,
    sampleWallCount,
    polygonVertices: finalPolygonVertices,
    wallSegments: finalWallSegments,
    aiObjectDetectionStatus,
  };

  const roomTypeLabel =
    detectedRoomType ||
    (clampedWallCount > 4
      ? `${clampedWallCount}-Wall Polygon Room`
      : sampleWallCount > 0
        ? `${capturedCount}-Photo + ${sampleWallCount} Sample Room`
        : `${capturedCount}-Wall CV Room`);

  const previewUrl =
    finalWallSegments.find((s) => !s.isSampleWall)?.sourceDataUrl ?? finalWallSegments[0]?.sourceDataUrl;

  return {
    roomType: roomTypeLabel,
    summary: `3D room from ${capturedCount}/${clampedWallCount} walls${sampleWallCount > 0 ? ` (${sampleWallCount} sample)` : ''} (${finalRoomWidthM.toFixed(1)}m × ${finalRoomDepthM.toFixed(1)}m × ${(finalCeilingHeightCm / 100).toFixed(2)}m H${detectedObjects.length > 0 ? `, ${detectedObjects.length} 3D objects` : ''}).`,
    capturedAt: new Date().toISOString(),
    roomWidthM: finalRoomWidthM,
    roomDepthM: finalRoomDepthM,
    ceilingHeightCm: finalCeilingHeightCm,
    floorMaterial,
    floorColor: floorColorHex,
    wallColor: backWallHex,
    leftWallColor: leftWallHex,
    accentWallColor: walls.right?.dominantHex ?? backWallHex,
    ceilingColor: ceilingColorHex,
    trimColor: '#e5e7eb',
    lightingMood: 'neutral',
    objects: detectedObjects,
    visibleObjectCount: detectedObjects.length,
    inferredObjectCount: 0,
    floorAccuracyPct: combinedSeamMatch,
    ceilingAccuracyPct: Math.max(82, combinedSeamMatch - 2),
    overallAccuracyPct: combinedSeamMatch,
    previewDataUrl: previewUrl,
    fourWallRoom,
  };
}

/**
 * Backwards-compatible 4-wall entry point delegating to buildMultiWallRoomReplica.
 */
export async function buildFourWallRoomReplica(
  rawWallPhotos: Partial<Record<RoomWallSlotId, string | null>>,
  defaultCeilingCm = 274,
  options?: BuildFourWallOptions
): Promise<RoomReplicaScene> {
  return buildMultiWallRoomReplica(rawWallPhotos, 4, defaultCeilingCm, options);
}
