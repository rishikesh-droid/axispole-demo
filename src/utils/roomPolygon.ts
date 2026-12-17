import type { RoomPoint2D, RoomShapePresetId } from '../types/pole';

export const MIN_CUSTOM_WALLS = 4;
export const MAX_CUSTOM_WALLS = 10;
export const MIN_EDGE_LENGTH_M = 0.85;

export interface PolygonEdgeInfo {
  index: number;
  start: RoomPoint2D;
  end: RoomPoint2D;
  midX: number;
  midZ: number;
  lengthM: number;
  /** Unit normal pointing INWARD into the room (for clockwise XZ polygons) */
  inwardNormalX: number;
  inwardNormalZ: number;
  /** Unit normal pointing OUTWARD from the room */
  outwardNormalX: number;
  outwardNormalZ: number;
}

export interface PolygonBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  widthM: number;
  depthM: number;
  centerX: number;
  centerZ: number;
}

export interface RoomShapePresetOption {
  id: RoomShapePresetId;
  label: string;
  shortLabel: string;
  walls: number;
}

export const ROOM_SHAPE_PRESETS: RoomShapePresetOption[] = [
  { id: 'rect-4', label: '4 Walls · Rectangle', shortLabel: '4 Rect', walls: 4 },
  { id: 'pentagon-5', label: '5 Walls · Chamfered', shortLabel: '5 Walls', walls: 5 },
  { id: 'l-shape-6', label: '6 Walls · L-Shape', shortLabel: '6 L-Shape', walls: 6 },
  { id: 'hex-6', label: '6 Walls · Hexagon', shortLabel: '6 Hex', walls: 6 },
  { id: 'octagon-8', label: '8 Walls · Octagon', shortLabel: '8 Oct', walls: 8 },
];

export function clampWallCount(n: number): number {
  if (!Number.isFinite(n)) return MIN_CUSTOM_WALLS;
  return Math.max(MIN_CUSTOM_WALLS, Math.min(MAX_CUSTOM_WALLS, Math.round(n)));
}

/**
 * Signed area in XZ top-down coordinates (+X right, +Z down).
 * Positive area corresponds to clockwise winding in screen/top-down coordinates.
 */
export function computeSignedPolygonArea(poly: RoomPoint2D[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return sum * 0.5;
}

export function computePolygonAreaSqM(poly: RoomPoint2D[]): number {
  return Math.abs(computeSignedPolygonArea(poly));
}

export function ensureClockwisePolygon(poly: RoomPoint2D[]): RoomPoint2D[] {
  if (poly.length < 3) return poly.map((p) => ({ x: p.x, z: p.z }));
  const area = computeSignedPolygonArea(poly);
  const copy = poly.map((p) => ({
    x: Number(p.x.toFixed(3)),
    z: Number(p.z.toFixed(3)),
  }));
  return area < 0 ? copy.reverse() : copy;
}

export function computePolygonBounds(poly: RoomPoint2D[]): PolygonBounds {
  if (poly.length === 0) {
    return { minX: -2, maxX: 2, minZ: -2, maxZ: 2, widthM: 4, depthM: 4, centerX: 0, centerZ: 0 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const widthM = Math.max(0.5, Number((maxX - minX).toFixed(3)));
  const depthM = Math.max(0.5, Number((maxZ - minZ).toFixed(3)));
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    widthM,
    depthM,
    centerX: (minX + maxX) * 0.5,
    centerZ: (minZ + maxZ) * 0.5,
  };
}

/**
 * Generates a clean architectural room polygon (4–10 walls) scaled to exact widthM × depthM
 * and centered at (0, 0) with canonical clockwise top-down winding.
 */
export function generateRoomPolygon(
  wallCount: number,
  widthM: number,
  depthM: number,
  preset?: RoomShapePresetId
): RoomPoint2D[] {
  const n = clampWallCount(wallCount);
  const halfW = Math.max(1.0, widthM) * 0.5;
  const halfD = Math.max(1.0, depthM) * 0.5;

  if (preset === 'rect-4' || (n === 4 && (!preset || preset === 'custom'))) {
    return ensureClockwisePolygon([
      { x: -halfW, z: -halfD },
      { x: halfW, z: -halfD },
      { x: halfW, z: halfD },
      { x: -halfW, z: halfD },
    ]);
  }

  if (preset === 'l-shape-6' && n === 6) {
    // Architectural 6-wall L-shaped studio with open cutout in front-right quadrant
    return ensureClockwisePolygon([
      { x: -halfW, z: -halfD },
      { x: halfW, z: -halfD },
      { x: halfW, z: halfD * 0.08 },
      { x: halfW * 0.08, z: halfD * 0.08 },
      { x: halfW * 0.08, z: halfD },
      { x: -halfW, z: halfD },
    ]);
  }

  if (preset === 'pentagon-5' && n === 5) {
    // Clean 5-wall architectural studio with angled bay corner at back-right
    return ensureClockwisePolygon([
      { x: -halfW, z: -halfD },
      { x: halfW * 0.25, z: -halfD },
      { x: halfW, z: -halfD * 0.18 },
      { x: halfW, z: halfD },
      { x: -halfW, z: halfD },
    ]);
  }

  // Regular/proportional N-wall polygon (5..10 walls) with a flat back wall parallel to X axis
  const raw: RoomPoint2D[] = [];
  const startAngle = -Math.PI / 2 - Math.PI / n;
  for (let i = 0; i < n; i++) {
    const theta = startAngle + (i * Math.PI * 2) / n;
    raw.push({
      x: Math.cos(theta),
      z: Math.sin(theta),
    });
  }

  // Normalize to exact bounding box [-halfW, halfW] × [-halfD, halfD]
  const rawBounds = computePolygonBounds(raw);
  const scaleX = (halfW * 2) / Math.max(0.001, rawBounds.maxX - rawBounds.minX);
  const scaleZ = (halfD * 2) / Math.max(0.001, rawBounds.maxZ - rawBounds.minZ);

  const scaled = raw.map((p) => ({
    x: Number(((p.x - rawBounds.centerX) * scaleX).toFixed(3)),
    z: Number(((p.z - rawBounds.centerZ) * scaleZ).toFixed(3)),
  }));
  return ensureClockwisePolygon(scaled);
}

/**
 * Returns the active polygon for any room config (always returns at least 4 clockwise points).
 */
export function getActiveRoomPolygon(
  widthM: number,
  depthM: number,
  polygon?: RoomPoint2D[],
  wallCount = 4,
  preset: RoomShapePresetId = 'rect-4'
): RoomPoint2D[] {
  if (polygon && polygon.length >= MIN_CUSTOM_WALLS && polygon.length <= MAX_CUSTOM_WALLS) {
    return ensureClockwisePolygon(polygon);
  }
  return generateRoomPolygon(wallCount, widthM, depthM, preset);
}

/**
 * Returns true if the room is a standard axis-aligned 4-wall rectangle matching widthM × depthM.
 * Standard 4-wall rooms keep the iconic Studio/Home open-corner cutaway shell.
 */
export function isDefaultRectangularRoom(
  widthM: number,
  depthM: number,
  polygon?: RoomPoint2D[]
): boolean {
  if (!polygon || polygon.length === 0) return true;
  if (polygon.length !== 4) return false;
  const halfW = widthM * 0.5;
  const halfD = depthM * 0.5;
  const tol = 0.04;
  // Every vertex must sit at (±halfW, ±halfD) and span all 4 quadrants
  const seen = new Set<string>();
  for (const p of polygon) {
    if (Math.abs(Math.abs(p.x) - halfW) > tol || Math.abs(Math.abs(p.z) - halfD) > tol) {
      return false;
    }
    seen.add(`${p.x >= 0 ? '+' : '-'}${p.z >= 0 ? '+' : '-'}`);
  }
  return seen.size === 4;
}

/**
 * Scales an existing polygon proportionally to match new roomWidthM × roomDepthM
 * while keeping its exact custom shape (L-shape, chamfered, dragged corners, etc.).
 */
export function scalePolygonToDimensions(
  poly: RoomPoint2D[],
  targetWidthM: number,
  targetDepthM: number
): RoomPoint2D[] {
  const b = computePolygonBounds(poly);
  const sx = Math.max(1.0, targetWidthM) / Math.max(0.2, b.widthM);
  const sz = Math.max(1.0, targetDepthM) / Math.max(0.2, b.depthM);
  return ensureClockwisePolygon(
    poly.map((p) => ({
      x: Number(((p.x - b.centerX) * sx).toFixed(3)),
      z: Number(((p.z - b.centerZ) * sz).toFixed(3)),
    }))
  );
}

/**
 * Computes rich edge metadata (endpoints, midpoint, length, inward & outward normals).
 */
export function getPolygonEdges(poly: RoomPoint2D[]): PolygonEdgeInfo[] {
  const cw = ensureClockwisePolygon(poly);
  const edges: PolygonEdgeInfo[] = [];
  for (let i = 0; i < cw.length; i++) {
    const start = cw[i];
    const end = cw[(i + 1) % cw.length];
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const len = Math.max(1e-5, Math.hypot(dx, dz));
    // For clockwise winding in (+X right, +Z down): inward normal is (-dz/len, dx/len)
    const inwardNormalX = -dz / len;
    const inwardNormalZ = dx / len;
    edges.push({
      index: i,
      start,
      end,
      midX: (start.x + end.x) * 0.5,
      midZ: (start.z + end.z) * 0.5,
      lengthM: Number(len.toFixed(2)),
      inwardNormalX,
      inwardNormalZ,
      outwardNormalX: -inwardNormalX,
      outwardNormalZ: -inwardNormalZ,
    });
  }
  return edges;
}

/**
 * Ray-casting point-in-polygon check (inclusive of boundary within small epsilon).
 */
export function isPointInsidePolygon(x: number, z: number, poly: RoomPoint2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;

    // On-edge tolerance check
    if (pointToSegmentDistance(x, z, xi, zi, xj, zj) < 1e-4) {
      return true;
    }

    const intersect =
      zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointToSegmentDistance(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-10) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + t * dx;
  const cz = az + t * dz;
  return Math.hypot(px - cx, pz - cz);
}

/**
 * Minimum Euclidean distance from (x, z) to any wall segment of the room polygon.
 */
export function distanceToPolygonEdges(x: number, z: number, poly: RoomPoint2D[]): number {
  if (poly.length < 3) return 0;
  let minD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const d = pointToSegmentDistance(x, z, a.x, a.z, b.x, b.z);
    if (d < minD) minD = d;
  }
  return minD === Infinity ? 0 : minD;
}

/**
 * Returns the signed clearance from (x, z) to the room polygon boundary:
 * positive inside the room, negative outside.
 */
export function signedDistanceInsidePolygon(x: number, z: number, poly: RoomPoint2D[]): number {
  const d = distanceToPolygonEdges(x, z, poly);
  return isPointInsidePolygon(x, z, poly) ? d : -d;
}

function segmentsProperlyIntersect(
  a: RoomPoint2D,
  b: RoomPoint2D,
  c: RoomPoint2D,
  d: RoomPoint2D
): boolean {
  const orient = (p: RoomPoint2D, q: RoomPoint2D, r: RoomPoint2D) =>
    (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < -1e-6 && o3 * o4 < -1e-6;
}

export function isSimpleValidPolygon(poly: RoomPoint2D[], minEdgeM = MIN_EDGE_LENGTH_M): boolean {
  const n = poly.length;
  if (n < MIN_CUSTOM_WALLS || n > MAX_CUSTOM_WALLS) return false;
  if (computePolygonAreaSqM(poly) < 1.2) return false;

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (Math.hypot(b.x - a.x, b.z - a.z) < minEdgeM) return false;
  }

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = poly[j];
      const d = poly[(j + 1) % n];
      if (segmentsProperlyIntersect(a, b, c, d)) return false;
    }
  }
  return true;
}

/**
 * Recenters a polygon so its bounding-box center sits cleanly at (0, 0).
 */
export function recenterPolygon(poly: RoomPoint2D[]): {
  polygon: RoomPoint2D[];
  widthM: number;
  depthM: number;
  shiftX: number;
  shiftZ: number;
} {
  const b = computePolygonBounds(poly);
  const shifted = ensureClockwisePolygon(
    poly.map((p) => ({
      x: Number((p.x - b.centerX).toFixed(3)),
      z: Number((p.z - b.centerZ).toFixed(3)),
    }))
  );
  return {
    polygon: shifted,
    widthM: Number(b.widthM.toFixed(2)),
    depthM: Number(b.depthM.toFixed(2)),
    shiftX: -b.centerX,
    shiftZ: -b.centerZ,
  };
}

/**
 * Drags a single corner vertex of the polygon cleanly, preventing self-intersections,
 * collapsed edges, or exceeding the studio max dimension.
 */
export function movePolygonVertex(
  poly: RoomPoint2D[],
  vertexIndex: number,
  targetX: number,
  targetZ: number,
  maxDimensionM = 30.48
): RoomPoint2D[] | null {
  const cw = ensureClockwisePolygon(poly);
  if (vertexIndex < 0 || vertexIndex >= cw.length) return null;
  const maxHalf = maxDimensionM * 0.5;
  const next = cw.map((p, idx) =>
    idx === vertexIndex
      ? {
          x: Number(Math.max(-maxHalf, Math.min(maxHalf, targetX)).toFixed(3)),
          z: Number(Math.max(-maxHalf, Math.min(maxHalf, targetZ)).toFixed(3)),
        }
      : { x: p.x, z: p.z }
  );

  // Reject dragging a vertex across the room that flips winding inside-out
  if (computeSignedPolygonArea(next) <= 1.2) return null;

  const bounds = computePolygonBounds(next);
  if (bounds.widthM > maxDimensionM + 0.05 || bounds.depthM > maxDimensionM + 0.05) {
    return null;
  }
  if (!isSimpleValidPolygon(next)) return null;
  return next;
}

/**
 * Drags/stretches an entire wall edge along its perpendicular normal by projecting
 * the pointer delta (deltaX, deltaZ) onto the edge normal.
 */
export function movePolygonEdge(
  poly: RoomPoint2D[],
  edgeIndex: number,
  deltaX: number,
  deltaZ: number,
  maxDimensionM = 30.48
): RoomPoint2D[] | null {
  const cw = ensureClockwisePolygon(poly);
  const n = cw.length;
  if (edgeIndex < 0 || edgeIndex >= n) return null;

  const edges = getPolygonEdges(cw);
  const edge = edges[edgeIndex];
  const proj = deltaX * edge.outwardNormalX + deltaZ * edge.outwardNormalZ;
  const moveX = edge.outwardNormalX * proj;
  const moveZ = edge.outwardNormalZ * proj;

  const i1 = edgeIndex;
  const i2 = (edgeIndex + 1) % n;
  const maxHalf = maxDimensionM * 0.5;

  const next = cw.map((p, idx) => {
    if (idx === i1 || idx === i2) {
      return {
        x: Number(Math.max(-maxHalf, Math.min(maxHalf, p.x + moveX)).toFixed(3)),
        z: Number(Math.max(-maxHalf, Math.min(maxHalf, p.z + moveZ)).toFixed(3)),
      };
    }
    return { x: p.x, z: p.z };
  });

  if (computeSignedPolygonArea(next) <= 1.2) return null;

  const bounds = computePolygonBounds(next);
  if (bounds.widthM > maxDimensionM + 0.05 || bounds.depthM > maxDimensionM + 0.05) {
    return null;
  }
  if (!isSimpleValidPolygon(next)) return null;
  return next;
}

/**
 * Finds the deepest interior point (pole of inaccessibility approximation) inside any room polygon.
 * Used as a guaranteed fallback anchor when a room is tighter than the minimum clearance radius
 * so the pole is still rendered cleanly inside the room (with a red ring + warning).
 */
export function findDeepestInteriorPoint(poly: RoomPoint2D[]): {
  x: number;
  z: number;
  inscribedRadiusM: number;
} {
  const b = computePolygonBounds(poly);
  let bestX = b.centerX;
  let bestZ = b.centerZ;
  let bestDist = signedDistanceInsidePolygon(bestX, bestZ, poly);

  const steps = 16;
  for (let ix = 1; ix < steps; ix++) {
    const gx = b.minX + (b.widthM * ix) / steps;
    for (let iz = 1; iz < steps; iz++) {
      const gz = b.minZ + (b.depthM * iz) / steps;
      const d = signedDistanceInsidePolygon(gx, gz, poly);
      if (d > bestDist) {
        bestDist = d;
        bestX = gx;
        bestZ = gz;
      }
    }
  }

  return {
    x: Number(bestX.toFixed(3)),
    z: Number(bestZ.toFixed(3)),
    inscribedRadiusM: Number(Math.max(0, bestDist).toFixed(2)),
  };
}

/**
 * Clamps a pole position inside a polygon room while keeping at least physical flange
 * margin (0.25m) from walls. If the room can satisfy the requested clearance margin,
 * pulls gently away from walls when outside the safe interior; if the room is smaller
 * than the clearance radius, allows placement inside the room while signaling clearance violation.
 */
export function clampPointInsidePolygon(
  rawX: number,
  rawZ: number,
  poly: RoomPoint2D[],
  physicalWallPadM = 0.25
): { x: number; z: number; clamped: boolean; wallDistanceM: number } {
  const inside = isPointInsidePolygon(rawX, rawZ, poly);
  const wallDist = distanceToPolygonEdges(rawX, rawZ, poly);

  if (inside && wallDist >= physicalWallPadM) {
    return {
      x: Number(rawX.toFixed(3)),
      z: Number(rawZ.toFixed(3)),
      clamped: false,
      wallDistanceM: Number(wallDist.toFixed(3)),
    };
  }

  const deepest = findDeepestInteriorPoint(poly);
  // Binary search along segment from deepest interior point toward (rawX, rawZ)
  let lo = 0;
  let hi = 1;
  const targetPad = Math.min(physicalWallPadM, Math.max(0.08, deepest.inscribedRadiusM * 0.85));
  for (let iter = 0; iter < 14; iter++) {
    const mid = (lo + hi) * 0.5;
    const mx = deepest.x + (rawX - deepest.x) * mid;
    const mz = deepest.z + (rawZ - deepest.z) * mid;
    const d = signedDistanceInsidePolygon(mx, mz, poly);
    if (d >= targetPad) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const cx = deepest.x + (rawX - deepest.x) * lo;
  const cz = deepest.z + (rawZ - deepest.z) * lo;
  return {
    x: Number(cx.toFixed(3)),
    z: Number(cz.toFixed(3)),
    clamped: true,
    wallDistanceM: Number(Math.max(0, signedDistanceInsidePolygon(cx, cz, poly)).toFixed(3)),
  };
}

/**
 * Computes the exact maximum number of poles that can fit in a rectangular or N-wall
 * polygon room while strictly satisfying X-POLE's minimum wall clearance AND inter-pole spacing.
 * Tests both orthogonal grid packing and staggered hexagonal packing and returns the higher count.
 */
export function computeMaxPolesForRoom(
  roomWidthM: number,
  roomDepthM: number,
  clearanceRadiusM = 1.83,
  polygon?: RoomPoint2D[],
  maxStudioCap = 64
): {
  maxPoles: number;
  maxPolesNonOverlapping: number;
  usableWidthM: number;
  usableDepthM: number;
} {
  const safeR = Math.max(0.5, clearanceRadiusM);
  const poly =
    polygon && polygon.length >= 4
      ? ensureClockwisePolygon(polygon)
      : generateRoomPolygon(4, roomWidthM, roomDepthM, 'rect-4');
  const bounds = computePolygonBounds(poly);
  const isRect = isDefaultRectangularRoom(roomWidthM, roomDepthM, polygon);

  const countPacking = (minWallM: number, minPoleSepM: number): number => {
    if (isRect) {
      const spanW = roomWidthM - minWallM * 2;
      const spanD = roomDepthM - minWallM * 2;
      if (spanW < -1e-4 || spanD < -1e-4) return 0;

      // Orthogonal grid
      const cols = Math.floor((spanW + 1e-4) / minPoleSepM) + 1;
      const rows = Math.floor((spanD + 1e-4) / minPoleSepM) + 1;
      const gridCount = cols * rows;

      // Staggered hexagonal packing (row spacing = sqrt(3)/2 * minPoleSepM)
      const rowStep = minPoleSepM * Math.sqrt(3) * 0.5;
      const hexRows = Math.floor((spanD + 1e-4) / rowStep) + 1;
      let hexCount = 0;
      for (let r = 0; r < hexRows; r++) {
        const offset = r % 2 === 1 ? minPoleSepM * 0.5 : 0;
        const avail = spanW - offset;
        if (avail >= -1e-4) {
          hexCount += Math.floor((avail + 1e-4) / minPoleSepM) + 1;
        }
      }

      return Math.min(maxStudioCap, Math.max(gridCount, hexCount));
    }

    // General N-wall polygon packing (test orthogonal + hex lattice clipped to safe polygon interior)
    const minX = bounds.minX + minWallM;
    const maxX = bounds.maxX - minWallM;
    const minZ = bounds.minZ + minWallM;
    const maxZ = bounds.maxZ - minWallM;
    if (maxX < minX - 1e-4 || maxZ < minZ - 1e-4) return 0;

    let best = 0;
    const rowStepHex = minPoleSepM * Math.sqrt(3) * 0.5;

    for (const mode of ['grid', 'hex'] as const) {
      const dz = mode === 'hex' ? rowStepHex : minPoleSepM;
      for (const phase of [0, 0.5]) {
        let count = 0;
        let rowIdx = 0;
        for (let z = minZ + dz * phase * 0.25; z <= maxZ + 1e-4; z += dz) {
          const xShift = mode === 'hex' && rowIdx % 2 === 1 ? minPoleSepM * 0.5 : 0;
          for (let x = minX + xShift; x <= maxX + 1e-4; x += minPoleSepM) {
            if (signedDistanceInsidePolygon(x, z, poly) >= minWallM - 1e-3) {
              count++;
            }
          }
          rowIdx++;
        }
        if (count > best) best = count;
      }
    }

    // Check deepest interior point for at least 1 pole if polygon just fits one circle
    if (best === 0) {
      const deepest = findDeepestInteriorPoint(poly);
      if (deepest.inscribedRadiusM >= minWallM - 1e-3) {
        best = 1;
      }
    }

    return Math.min(maxStudioCap, best);
  };

  const maxPoles = countPacking(safeR, safeR);
  const maxPolesNonOverlapping = countPacking(safeR, safeR * 2);

  return {
    maxPoles,
    maxPolesNonOverlapping,
    usableWidthM: Number(Math.max(0, bounds.widthM - safeR * 2).toFixed(2)),
    usableDepthM: Number(Math.max(0, bounds.depthM - safeR * 2).toFixed(2)),
  };
}

/**
 * Clips a 2D XZ polygon to the vertical strip minX <= x <= maxX using
 * Sutherland-Hodgman half-plane clipping. Used to slice custom N-wall vaulted
 * ceilings cleanly along multi-bay roof planes.
 */
export function clipPolygonToXBand(
  poly: RoomPoint2D[],
  minX: number,
  maxX: number
): RoomPoint2D[] {
  const clipHalfPlane = (
    input: RoomPoint2D[],
    isInside: (p: RoomPoint2D) => boolean,
    boundX: number
  ): RoomPoint2D[] => {
    if (input.length === 0) return [];
    const output: RoomPoint2D[] = [];
    for (let i = 0; i < input.length; i++) {
      const curr = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      const currIn = isInside(curr);
      const prevIn = isInside(prev);

      if (currIn !== prevIn) {
        const dx = curr.x - prev.x;
        const t = Math.abs(dx) > 1e-8 ? (boundX - prev.x) / dx : 0.5;
        output.push({
          x: boundX,
          z: prev.z + t * (curr.z - prev.z),
        });
      }
      if (currIn) {
        output.push({ x: curr.x, z: curr.z });
      }
    }
    return output;
  };

  const afterMin = clipHalfPlane(poly, (p) => p.x >= minX - 1e-5, minX);
  const afterMax = clipHalfPlane(afterMin, (p) => p.x <= maxX + 1e-5, maxX);
  // Deduplicate near-coincident consecutive vertices
  const clean: RoomPoint2D[] = [];
  for (const p of afterMax) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.z - last.z) > 1e-4) {
      clean.push(p);
    }
  }
  if (
    clean.length >= 2 &&
    Math.hypot(clean[0].x - clean[clean.length - 1].x, clean[0].z - clean[clean.length - 1].z) <=
      1e-4
  ) {
    clean.pop();
  }
  return clean.length >= 3 ? clean : [];
}
