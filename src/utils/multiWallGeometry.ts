import type {
  AnyWallSlotId,
  ExtraWallSlotId,
  PolygonWallSegment,
  RoomReplicaObject,
  RoomReplicaObjectType,
  RoomWallViewMode,
} from '../types/pole';
import { sanitizeHexColor, VALID_REPLICA_OBJECT_TYPES } from './roomReplica';

export const EXTRA_WALL_SLOT_IDS: ExtraWallSlotId[] = ['wall-5', 'wall-6', 'wall-7', 'wall-8'];
export const ALL_WALL_SLOT_IDS: AnyWallSlotId[] = [
  'back',
  'front',
  'left',
  'right',
  'wall-5',
  'wall-6',
  'wall-7',
  'wall-8',
];
export const MIN_ROOM_WALLS = 4;
export const MAX_ROOM_WALLS = 8;

export interface WallSlotDescriptor {
  id: AnyWallSlotId;
  title: string;
  shortLabel: string;
  hint: string;
  stepNumber: number;
  isExtra: boolean;
}

export function getActiveCaptureSlots(wallCount: number): AnyWallSlotId[] {
  const clamped = Math.max(MIN_ROOM_WALLS, Math.min(MAX_ROOM_WALLS, Math.round(wallCount)));
  return ALL_WALL_SLOT_IDS.slice(0, clamped);
}

/**
 * Returns the clockwise 3D room perimeter order starting from Front Facing (-Z wall).
 * - For 4 walls: back (-Z) -> right (+X) -> front (+Z) -> left (-X)
 * - For 5..8 walls: back -> right -> wall-5..wall-N -> front -> left
 * This keeps Front Facing straight ahead, Left on the left, Right on the right, and extra angled walls seamlessly integrated.
 */
export function getClockwisePerimeterSlots(wallCount: number): AnyWallSlotId[] {
  const clamped = Math.max(MIN_ROOM_WALLS, Math.min(MAX_ROOM_WALLS, Math.round(wallCount)));
  if (clamped === 4) {
    return ['back', 'right', 'front', 'left'];
  }
  const extras = EXTRA_WALL_SLOT_IDS.slice(0, clamped - 4);
  return ['back', 'right', ...extras, 'front', 'left'];
}

export function getWallSlotDescriptor(slot: AnyWallSlotId, wallCount = 4): WallSlotDescriptor {
  if (slot === 'back') {
    return {
      id: 'back',
      title: 'Front Facing',
      shortLabel: 'Front',
      hint: '1st photo: Face the main wall straight ahead of you.',
      stepNumber: 1,
      isExtra: false,
    };
  }
  if (slot === 'front') {
    return {
      id: 'front',
      title: 'Back Wall',
      shortLabel: 'Back',
      hint: '2nd photo: Turn around 180° and capture the wall behind you.',
      stepNumber: 2,
      isExtra: false,
    };
  }
  if (slot === 'left') {
    return {
      id: 'left',
      title: 'Left Side',
      shortLabel: 'Left',
      hint: '3rd photo: Capture the side wall on your left.',
      stepNumber: 3,
      isExtra: false,
    };
  }
  if (slot === 'right') {
    return {
      id: 'right',
      title: 'Right Side',
      shortLabel: 'Right',
      hint: '4th photo: Capture the side wall on your right.',
      stepNumber: 4,
      isExtra: false,
    };
  }
  const idx = EXTRA_WALL_SLOT_IDS.indexOf(slot);
  const num = idx >= 0 ? 5 + idx : Math.min(MAX_ROOM_WALLS, wallCount);
  return {
    id: slot,
    title: `Wall ${num} (Angled)`,
    shortLabel: `Wall ${num}`,
    hint: `Extra wall ${num}: Capture an angled, bay, or corner wall for a ${Math.max(num, wallCount)}-wall room.`,
    stepNumber: num,
    isExtra: true,
  };
}

export interface ComputedWallEdge {
  id: AnyWallSlotId;
  wallIndex: number;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  lengthM: number;
  centerX: number;
  centerZ: number;
  normalX: number;
  normalZ: number;
  rotY: number;
}

export interface RoomPolygonLayout {
  vertices: { x: number; z: number }[];
  edges: ComputedWallEdge[];
  roomWidthM: number;
  roomDepthM: number;
}

/**
 * Computes a watertight, closed 2D floor polygon centered at (0, 0) for 4..8 wall rooms.
 * - For 4 walls: exact rectangle W x D matching wall lengths [W, D, W, D].
 * - For 5..8 walls: exact cyclic convex polygon solved via circumradius bisection so every wall
 *   matches its photogrammetric length while Wall 0 ('back') stays horizontal at the front (-Z).
 */
export function computeRoomPolygonLayout(
  slotIds: AnyWallSlotId[],
  wallLengthsM: number[]
): RoomPolygonLayout {
  const n = slotIds.length;
  const safeLengths = slotIds.map((_, i) => {
    const v = wallLengthsM[i];
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(1.2, Math.min(10.5, v)) : 3.2;
  });

  if (n <= 4) {
    const W = Number((((safeLengths[0] ?? 3.6) + (safeLengths[2] ?? safeLengths[0] ?? 3.6)) / 2).toFixed(2));
    const D = Number((((safeLengths[1] ?? 3.4) + (safeLengths[3] ?? safeLengths[1] ?? 3.4)) / 2).toFixed(2));
    const halfW = W / 2;
    const halfD = D / 2;
    const vertices = [
      { x: -halfW, z: -halfD },
      { x: halfW, z: -halfD },
      { x: halfW, z: halfD },
      { x: -halfW, z: halfD },
    ];
    const edges = buildEdgesFromVertices(slotIds.slice(0, 4), vertices);
    return {
      vertices,
      edges,
      roomWidthM: W,
      roomDepthM: D,
    };
  }

  // Ensure polygon closure inequality: no edge exceeds 82% of the sum of remaining edges
  const totalRaw = safeLengths.reduce((s, v) => s + v, 0);
  const lengths = safeLengths.map((len) => {
    const others = totalRaw - len;
    return Math.min(len, Math.max(1.2, others * 0.82));
  });

  const maxL = Math.max(...lengths);
  const perimeter = lengths.reduce((s, v) => s + v, 0);
  const rMin = maxL / 2 + 1e-4;
  const angleSumAt = (R: number) =>
    lengths.reduce((sum, L) => sum + 2 * Math.asin(Math.min(1, L / (2 * R))), 0);

  let centralAngles: number[];
  let radius: number;

  if (angleSumAt(rMin) >= Math.PI * 2) {
    let lo = rMin;
    let hi = Math.max(rMin * 2, perimeter);
    while (angleSumAt(hi) > Math.PI * 2 && hi < 500) {
      hi *= 2;
    }
    for (let iter = 0; iter < 44; iter++) {
      const mid = (lo + hi) / 2;
      if (angleSumAt(mid) > Math.PI * 2) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    radius = (lo + hi) / 2;
    centralAngles = lengths.map((L) => 2 * Math.asin(Math.min(1, L / (2 * radius))));
  } else {
    centralAngles = lengths.map((L) => (L / perimeter) * Math.PI * 2);
    radius = perimeter / (2 * n * Math.sin(Math.PI / n));
  }

  // Place vertices clockwise in XZ plane so edge 0 (V0 -> V1, Front Facing wall) is horizontal at z < 0
  const startAngle = -Math.PI / 2 - centralAngles[0] / 2;
  const rawVerts: { x: number; z: number }[] = [];
  let theta = startAngle;
  for (let i = 0; i < n; i++) {
    rawVerts.push({
      x: Math.cos(theta) * radius,
      z: Math.sin(theta) * radius,
    });
    theta += centralAngles[i];
  }

  // Center bounding box around (0, 0) and scale gently if exceeding 10.5m max room span
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const v of rawVerts) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }

  const rawW = Math.max(1.5, maxX - minX);
  const rawD = Math.max(1.5, maxZ - minZ);
  const maxSpan = Math.max(rawW, rawD);
  const clampScale = maxSpan > 10.5 ? 10.5 / maxSpan : 1.0;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;

  const vertices = rawVerts.map((v) => ({
    x: Number(((v.x - cx) * clampScale).toFixed(4)),
    z: Number(((v.z - cz) * clampScale).toFixed(4)),
  }));

  const roomWidthM = Number(Math.max(1.5, Math.min(10.5, rawW * clampScale)).toFixed(2));
  const roomDepthM = Number(Math.max(1.5, Math.min(10.5, rawD * clampScale)).toFixed(2));
  const edges = buildEdgesFromVertices(slotIds, vertices);

  return {
    vertices,
    edges,
    roomWidthM,
    roomDepthM,
  };
}

function buildEdgesFromVertices(
  slotIds: AnyWallSlotId[],
  vertices: { x: number; z: number }[]
): ComputedWallEdge[] {
  const n = Math.min(slotIds.length, vertices.length);
  const edges: ComputedWallEdge[] = [];
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.max(0.01, Math.hypot(dx, dz));
    // Clockwise polygon in XZ (+X right, +Z down): inward normal is (-dz/len, dx/len)
    const normalX = -dz / len;
    const normalZ = dx / len;
    const rotY = Math.atan2(normalX, normalZ);
    edges.push({
      id: slotIds[i],
      wallIndex: i,
      startX: a.x,
      startZ: a.z,
      endX: b.x,
      endZ: b.z,
      lengthM: Number(len.toFixed(3)),
      centerX: Number(((a.x + b.x) / 2).toFixed(4)),
      centerZ: Number(((a.z + b.z) / 2).toFixed(4)),
      normalX: Number(normalX.toFixed(5)),
      normalZ: Number(normalZ.toFixed(5)),
      rotY: Number(rotY.toFixed(5)),
    });
  }
  return edges;
}

/**
 * Determines whether a wall segment should be visible under the active room cutaway mode.
 * Works seamlessly for both 4-wall rectangular rooms and 5..8 wall polygonal rooms.
 */
export function isWallSegmentVisibleInViewMode(
  seg: Pick<PolygonWallSegment, 'id' | 'normalX' | 'normalZ'>,
  viewMode: RoomWallViewMode,
  wallCount = 4
): boolean {
  if (viewMode === 'full') return true;
  if (wallCount <= 4) {
    if (viewMode === 'front-open') return seg.id !== 'front';
    if (viewMode === 'back-left') return seg.id === 'back' || seg.id === 'left';
    if (viewMode === 'back-right') return seg.id === 'back' || seg.id === 'right';
    return true;
  }
  // N-wall polygon rooms: filter cleanly by inward normal direction
  if (viewMode === 'front-open') {
    return seg.normalZ > -0.42;
  }
  if (viewMode === 'back-left') {
    return seg.normalZ > -0.25 && seg.normalX > -0.35;
  }
  if (viewMode === 'back-right') {
    return seg.normalZ > -0.25 && seg.normalX < 0.35;
  }
  return true;
}

/**
 * Point-in-convex-polygon test (clockwise vertices in XZ) with optional inward margin.
 */
export function clampPointInsidePolygon(
  x: number,
  z: number,
  edges: Pick<ComputedWallEdge, 'startX' | 'startZ' | 'normalX' | 'normalZ'>[],
  marginM = 0.12
): { x: number; z: number } {
  let px = x;
  let pz = z;
  for (let pass = 0; pass < 3; pass++) {
    for (const e of edges) {
      const signedDist = (px - e.startX) * e.normalX + (pz - e.startZ) * e.normalZ;
      if (signedDist < marginM) {
        const push = marginM - signedDist;
        px += e.normalX * push;
        pz += e.normalZ * push;
      }
    }
  }
  return { x: Number(px.toFixed(3)), z: Number(pz.toFixed(3)) };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = sanitizeHexColor(hex, '#e4e6ec').slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

/**
 * Generates a cohesive architectural sample wall buffer matching the room's captured wall tone
 * (subtle plaster vertical gradient, soft upper ceiling cove shadow, crisp baseboard skirting,
 * and delicate recessed architectural trim) for any un-uploaded wall slots.
 */
export function generateSampleWallRgba(
  width: number,
  height: number,
  ambientWallHex = '#e6e8ee'
): Uint8ClampedArray {
  const [rawR, rawG, rawB] = hexToRgb(ambientWallHex);
  // Keep sample wall gently bright, neutral, and harmonious with uploaded walls
  const baseR = Math.round(rawR * 0.62 + 232 * 0.38);
  const baseG = Math.round(rawG * 0.62 + 234 * 0.38);
  const baseB = Math.round(rawB * 0.62 + 239 * 0.38);

  const rgba = new Uint8ClampedArray(width * height * 4);
  const baseboardY = Math.round(height * 0.94);
  const crownY = Math.round(height * 0.035);
  const panelTop = Math.round(height * 0.16);
  const panelBot = Math.round(height * 0.84);
  const panelLeft = Math.round(width * 0.1);
  const panelRight = Math.round(width * 0.9);

  for (let y = 0; y < height; y++) {
    const yn = y / Math.max(1, height - 1);
    // Soft vertical lighting gradient (slight studio skylight falloff)
    const vShade = 1.02 - yn * 0.075;
    // Soft top ceiling ambient occlusion
    const crownAO = y < crownY ? 0.92 + 0.08 * (y / Math.max(1, crownY)) : 1.0;

    for (let x = 0; x < width; x++) {
      const xn = x / Math.max(1, width - 1);
      // Soft corner ambient occlusion near left/right seams
      const edgeDist = Math.min(xn, 1 - xn);
      const cornerAO = edgeDist < 0.08 ? 0.94 + 0.06 * (edgeDist / 0.08) : 1.0;

      // Subtle architectural micro-grain (deterministic, zero flicker)
      const grain = (((x * 37 + y * 17) % 7) - 3) * 0.45;
      const shade = vShade * crownAO * cornerAO;

      let r = baseR * shade + grain;
      let g = baseG * shade + grain;
      let b = baseB * shade + grain;

      // Delicate wainscoting / recessed architectural molding line
      const onPanelBorder =
        ((y === panelTop || y === panelBot) && x >= panelLeft && x <= panelRight) ||
        ((x === panelLeft || x === panelRight) && y >= panelTop && y <= panelBot);
      if (onPanelBorder) {
        r -= 10;
        g -= 10;
        b -= 9;
      }

      // Clean architectural baseboard skirting at bottom 6%
      if (y >= baseboardY) {
        const isLip = y <= baseboardY + 2;
        const skirtBase = isLip ? 210 : 236;
        r = skirtBase;
        g = skirtBase + 1;
        b = skirtBase + 3;
      }

      const o = (y * width + x) << 2;
      rgba[o] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[o + 3] = 255;
    }
  }

  return rgba;
}

export interface RawDetectedWallObject {
  wallIndex: number;
  type: string;
  label: string;
  alongWallFrac: number;
  distanceFromWallM: number;
  widthM: number;
  depthM: number;
  heightM: number;
  elevationM?: number;
  facingOffsetDeg?: number;
  primaryColor: string;
  secondaryColor: string;
  variant?: string;
  hasMonitor?: boolean;
  confidence: number;
}

const SKIP_ON_PHOTO_WALL = new Set<RoomReplicaObjectType>(['window', 'door', 'wall-art']);

function normalizeDetectedObjectType(raw: string): RoomReplicaObjectType | null {
  const t = raw.trim().toLowerCase().replace(/[_\s]+/g, '-');
  if ((VALID_REPLICA_OBJECT_TYPES as readonly string[]).includes(t)) {
    const cast = t as RoomReplicaObjectType;
    return SKIP_ON_PHOTO_WALL.has(cast) ? null : cast;
  }
  if (t.includes('desk') || t.includes('workstation')) return 'desk';
  if (t.includes('office') && t.includes('chair')) return 'office-chair';
  if (t.includes('chair') || t.includes('stool') || t.includes('armchair')) return 'chair';
  if (t.includes('table') || t.includes('nightstand') || t.includes('bench')) return 'table';
  if (t.includes('sofa') || t.includes('couch') || t.includes('loveseat')) return 'sofa';
  if (t.includes('bed') || t.includes('mattress')) return 'bed';
  if (t.includes('shelf') || t.includes('bookcase') || t.includes('rack')) return 'bookshelf';
  if (t.includes('wardrobe') || t.includes('closet') || t.includes('almirah')) return 'wardrobe';
  if (t.includes('cabinet') || t.includes('cupboard') || t.includes('dresser') || t.includes('drawer'))
    return 'cabinet';
  if (t.includes('tv') || t.includes('media') || t.includes('console')) return 'tv-stand';
  if (t.includes('rug') || t.includes('carpet')) return 'rug';
  if (t.includes('mat')) return 'fitness-mat';
  if (t.includes('plant') || t.includes('pot') || t.includes('tree')) return 'plant';
  if (t.includes('lamp') || t.includes('light')) return 'lamp';
  if (t.includes('mirror')) return 'mirror';
  return null;
}

/**
 * Projects AI wall-anchored object detections into exact world (x, z, rotationDeg) coordinates
 * inside a 4..8 wall room polygon, deduplicating overlapping corner views and clamping strictly inside walls.
 */
export function mapWallAnchoredObjectsToRoom(
  rawObjects: RawDetectedWallObject[],
  edges: ComputedWallEdge[],
  ceilingHeightCm: number
): RoomReplicaObject[] {
  if (!Array.isArray(rawObjects) || rawObjects.length === 0 || edges.length === 0) {
    return [];
  }

  const ceilingM = Math.max(2.14, Math.min(4.34, ceilingHeightCm / 100));
  const edgeByIndex = new Map<number, ComputedWallEdge>();
  for (const e of edges) {
    edgeByIndex.set(e.wallIndex, e);
  }

  const candidates: RoomReplicaObject[] = [];

  for (let i = 0; i < rawObjects.length; i++) {
    const raw = rawObjects[i];
    if (!raw || typeof raw.type !== 'string') continue;
    const type = normalizeDetectedObjectType(raw.type);
    if (!type) continue;

    const conf = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
      ? Math.max(0, Math.min(1, raw.confidence))
      : 0.72;
    if (conf < 0.55) continue;

    const edge = edgeByIndex.get(raw.wallIndex) ?? edges[0];
    if (!edge) continue;

    const isFlat = type === 'rug' || type === 'fitness-mat';
    const isMirror = type === 'mirror';

    const widthM = Number(
      Math.max(0.24, Math.min(Math.min(edge.lengthM * 0.85, 2.8), Number(raw.widthM) || 0.8)).toFixed(2)
    );
    const depthM = Number(
      Math.max(isMirror ? 0.05 : 0.2, Math.min(2.3, Number(raw.depthM) || (isMirror ? 0.06 : 0.55))).toFixed(2)
    );
    const heightM = Number(
      Math.max(
        isFlat ? 0.02 : 0.25,
        Math.min(ceilingM - 0.1, Number(raw.heightM) || (isFlat ? 0.02 : 0.85))
      ).toFixed(2)
    );

    const alongFrac = Math.max(
      0.08,
      Math.min(0.92, Number.isFinite(raw.alongWallFrac) ? raw.alongWallFrac : 0.5)
    );
    const minDistFromWall = isMirror ? 0.04 : depthM / 2 + 0.04;
    const rawDist = Number.isFinite(raw.distanceFromWallM) ? raw.distanceFromWallM : minDistFromWall;
    const distFromWall = Math.max(minDistFromWall, Math.min(2.6, rawDist));

    const tx = (edge.endX - edge.startX) / Math.max(0.01, edge.lengthM);
    const tz = (edge.endZ - edge.startZ) / Math.max(0.01, edge.lengthM);
    const anchorX = edge.startX + tx * (alongFrac * edge.lengthM);
    const anchorZ = edge.startZ + tz * (alongFrac * edge.lengthM);

    const worldX = anchorX + edge.normalX * distFromWall;
    const worldZ = anchorZ + edge.normalZ * distFromWall;

    const clamped = clampPointInsidePolygon(
      worldX,
      worldZ,
      edges,
      isMirror ? 0.03 : Math.min(0.45, Math.min(widthM, depthM) * 0.42 + 0.03)
    );

    const baseRotDeg = (edge.rotY * 180) / Math.PI;
    const offsetDeg = Number.isFinite(raw.facingOffsetDeg) ? Number(raw.facingOffsetDeg) : 0;
    const rotationDeg = Math.round((((baseRotDeg + offsetDeg + 180) % 360) + 360) % 360 - 180);

    const elevationM =
      typeof raw.elevationM === 'number' && Number.isFinite(raw.elevationM) && raw.elevationM >= 0.45
        ? Number(Math.min(ceilingM - heightM - 0.06, raw.elevationM).toFixed(2))
        : 0;

    const label =
      typeof raw.label === 'string' && raw.label.trim().length >= 2
        ? raw.label.replace(/[^\w\s\-/&]/g, '').trim().slice(0, 32)
        : type
            .split('-')
            .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
            .join(' ');

    candidates.push({
      id: `ai-obj-${i + 1}`,
      type,
      label,
      x: clamped.x,
      z: clamped.z,
      widthM,
      depthM,
      heightM,
      elevationM: elevationM > 0 ? elevationM : undefined,
      rotationDeg,
      primaryColor: sanitizeHexColor(raw.primaryColor, '#7a6450'),
      secondaryColor: sanitizeHexColor(raw.secondaryColor, '#373c45'),
      inferred: false,
      confidence: Number(conf.toFixed(2)),
      variant: typeof raw.variant === 'string' ? raw.variant : undefined,
      hasMonitor: raw.hasMonitor === true ? true : undefined,
    });
  }

  // Deduplicate objects seen across adjacent wall corner photos (keep higher confidence)
  candidates.sort((a, b) => b.confidence - a.confidence);
  const deduped: RoomReplicaObject[] = [];
  for (const obj of candidates) {
    const isDup = deduped.some((existing) => {
      const dist = Math.hypot(existing.x - obj.x, existing.z - obj.z);
      const sameCategory =
        existing.type === obj.type ||
        (existing.type.includes('chair') && obj.type.includes('chair')) ||
        ((existing.type === 'cabinet' || existing.type === 'wardrobe') &&
          (obj.type === 'cabinet' || obj.type === 'wardrobe'));
      return sameCategory && dist < 0.62;
    });
    if (!isDup) {
      deduped.push(obj);
    }
  }

  return deduped.slice(0, 16);
}
