import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export interface WallDetectionInput {
  wallId: string;
  wallIndex: number;
  label: string;
  lengthM: number;
  centerX: number;
  centerZ: number;
  normalX: number;
  normalZ: number;
  imageDataUrl: string;
}

export interface RoomObjectDetectionRequest {
  roomWidthM: number;
  roomDepthM: number;
  ceilingHeightCm: number;
  wallCount: number;
  walls: WallDetectionInput[];
}

export interface RawWallAnchoredObject {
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

export interface RoomObjectDetectionResponse {
  ok: true;
  engine: 'gemini-vision';
  modelUsed: string;
  roomType: string;
  floorMaterial: 'wood-light' | 'wood-dark' | 'tile' | 'carpet' | 'concrete';
  floorColor: string;
  estimatedRoomWidthM?: number;
  estimatedRoomDepthM?: number;
  estimatedCeilingHeightCm?: number;
  objects: RawWallAnchoredObject[];
}

const ALLOWED_TYPES = [
  'desk',
  'chair',
  'office-chair',
  'table',
  'sofa',
  'bed',
  'bookshelf',
  'cabinet',
  'wardrobe',
  'tv-stand',
  'rug',
  'plant',
  'lamp',
  'mirror',
  'fitness-mat',
];

const MODEL_CANDIDATES = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'] as const;
type ModelCandidate = (typeof MODEL_CANDIDATES)[number];
let cachedWorkingModel: ModelCandidate | null = null;

function getThinkingConfigForModel(model: ModelCandidate): Record<string, unknown> {
  if (model === 'gemini-4-hydrogen') {
    return { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } };
  }
  if (model === 'gemini-3.1-flash-lite') {
    return { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } };
  }
  return { thinkingConfig: { thinkingBudget: 0 } };
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl.trim());
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Vercel Environment Variables and redeploy.'
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateWithRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = /500|502|503|504|UNAVAILABLE|timeout/i.test(msg);
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
}

function clampFinite(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.max(min, Math.min(max, v)) * 100) / 100;
}

export async function detectRoomObjectsWithGemini(
  req: RoomObjectDetectionRequest
): Promise<RoomObjectDetectionResponse> {
  if (!Array.isArray(req.walls) || req.walls.length === 0) {
    const err = new Error('At least one captured wall photo is required for object detection.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const ai = getAiClient();
  const validWalls = req.walls.slice(0, 8);
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

  const wallDescriptions: string[] = [];
  for (const wall of validWalls) {
    const parsed = parseDataUrl(wall.imageDataUrl);
    if (!parsed) continue;
    wallDescriptions.push(
      `- wallIndex ${wall.wallIndex} ("${wall.label}", initial rough width ${wall.lengthM.toFixed(2)}m)`
    );
    parts.push({
      text: `Photo for wallIndex ${wall.wallIndex} — ${wall.label}:`,
    });
    parts.push({
      inlineData: {
        mimeType: parsed.mimeType,
        data: parsed.data,
      },
    });
  }

  if (wallDescriptions.length === 0) {
    const err = new Error('No valid base64 image photos were provided.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const prompt = [
    `You are an expert architectural 3D spatial analyzer for a pole-dance studio and home room configurator.`,
    `The user uploaded ${wallDescriptions.length} wall photo(s) of a ${req.wallCount}-sided room (initial rough guess: ${req.roomWidthM.toFixed(2)}m wide × ${req.roomDepthM.toFixed(2)}m deep × ${(req.ceilingHeightCm / 100).toFixed(2)}m ceiling).`,
    `Captured wall photos:\n${wallDescriptions.join('\n')}`,
    ``,
    `TASK 1 — REAL ROOM DIMENSIONS:`,
    `Use real-world architectural scale cues visible in the photos — standard interior door height (~2.05m), door width (~0.85m), floor tiles (~0.60m), wall switch height (~1.20m), desk height (~0.75m), potted plants, and furniture proportions — to estimate the true physical room size:`,
    `- estimatedRoomWidthM: realistic width (left-to-right across the front/back wall) in meters (1.8 to 10.0).`,
    `- estimatedRoomDepthM: realistic depth (front-to-back along the left/right walls) in meters (1.8 to 10.0).`,
    `- estimatedCeilingHeightCm: realistic floor-to-ceiling height in centimeters (214 to 420).`,
    ``,
    `TASK 2 — 3D FURNITURE & ROOM OBJECTS:`,
    `Identify ALL real freestanding or protruding 3D objects clearly visible inside this room (including tall potted plants/trees, desks, chairs, sofas, tables, cabinets, wardrobes, bookshelves, TV stands, floor lamps, mirrors, beds, rugs, fitness mats) so we can render them in 3D and check safe dance-pole clearance around them.`,
    ``,
    `STRICT RULES:`,
    `1. ONLY include real objects actually visible inside the main room. NEVER invent objects that are not visible. Do not include objects seen far away through an open doorway into another hallway/room.`,
    `2. DO NOT include doors, windows, light switches, wall logos, wall tiles, ceiling lights, or flat wall trim — the wall photos already display flat wall details.`,
    `3. Allowed object "type" values ONLY: ${ALLOWED_TYPES.join(', ')}.`,
    `4. For each detected object, report its position relative to the wall photo where it is most clearly visible:`,
    `   - wallIndex: integer index of that wall photo from the list above.`,
    `   - alongWallFrac: number from 0.08 (far left of that wall) to 0.92 (far right of that wall).`,
    `   - distanceFromWallM: how far the object's center protrudes inward from that wall into the room in meters (e.g. 0.28 for a potted plant or shelf against the wall, 0.45 for a desk/sofa against the wall, 0.95 for a bed/table pulled out).`,
    `   - widthM, depthM, heightM: realistic physical dimensions in meters.`,
    `   - elevationM: 0 for floor-standing items, or >0.5 for wall-mounted upper cupboards/shelves.`,
    `   - facingOffsetDeg: 0 when facing straight into the room away from its wall, 90 / -90 / 180 if rotated.`,
    `   - primaryColor & secondaryColor: accurate hex colors sampled from the photo (e.g. "#2e5e32" for green plant foliage, "#8b6547" for wood).`,
    `   - variant: optional helpful sub-type such as "tall-tree" for tall floor potted plants, "armchair", "wall-cupboard", etc.`,
    `   - confidence: 0.5 to 1.0 (omit anything below 0.52).`,
    `5. Avoid duplicates if the same corner item appears in two adjacent wall photos — report it once on the wall where it is most centered.`,
    `6. Classify floorMaterial ("wood-light" | "wood-dark" | "tile" | "carpet" | "concrete"), floorColor hex, and concise roomType (e.g. "Office Lobby", "Bedroom", "Living Room", "Home Studio").`,
  ].join('\n');

  parts.push({ text: prompt });

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      roomType: { type: Type.STRING },
      floorMaterial: {
        type: Type.STRING,
        description: 'One of wood-light, wood-dark, tile, carpet, concrete',
      },
      floorColor: { type: Type.STRING, description: 'Hex color string like #d4cfc7' },
      estimatedRoomWidthM: { type: Type.NUMBER },
      estimatedRoomDepthM: { type: Type.NUMBER },
      estimatedCeilingHeightCm: { type: Type.NUMBER },
      objects: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            wallIndex: { type: Type.INTEGER },
            type: { type: Type.STRING },
            label: { type: Type.STRING },
            alongWallFrac: { type: Type.NUMBER },
            distanceFromWallM: { type: Type.NUMBER },
            widthM: { type: Type.NUMBER },
            depthM: { type: Type.NUMBER },
            heightM: { type: Type.NUMBER },
            elevationM: { type: Type.NUMBER },
            facingOffsetDeg: { type: Type.NUMBER },
            primaryColor: { type: Type.STRING },
            secondaryColor: { type: Type.STRING },
            variant: { type: Type.STRING },
            hasMonitor: { type: Type.BOOLEAN },
            confidence: { type: Type.NUMBER },
          },
          required: [
            'wallIndex',
            'type',
            'label',
            'alongWallFrac',
            'distanceFromWallM',
            'widthM',
            'depthM',
            'heightM',
            'primaryColor',
            'secondaryColor',
            'confidence',
          ],
        },
      },
    },
    required: [
      'roomType',
      'floorMaterial',
      'floorColor',
      'estimatedRoomWidthM',
      'estimatedRoomDepthM',
      'estimatedCeilingHeightCm',
      'objects',
    ],
  };

  let response: { text?: string } | null = null;
  let modelUsed: string = cachedWorkingModel ?? MODEL_CANDIDATES[0];
  let lastModelErr: unknown = null;

  const orderedCandidates: ModelCandidate[] = cachedWorkingModel
    ? [cachedWorkingModel, ...MODEL_CANDIDATES.filter((m) => m !== cachedWorkingModel)]
    : [...MODEL_CANDIDATES];

  for (const candidate of orderedCandidates) {
    modelUsed = candidate;
    try {
      response = await generateWithRetry(() =>
        ai.models.generateContent({
          model: candidate,
          contents: { parts },
          config: {
            ...getThinkingConfigForModel(candidate),
            responseMimeType: 'application/json',
            responseSchema,
          },
        })
      );
      cachedWorkingModel = candidate;
      lastModelErr = null;
      break;
    } catch (err) {
      lastModelErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback =
        /404|NOT_FOUND|not found|not supported|invalid model|429|RESOURCE_EXHAUSTED/i.test(msg);
      if (!canFallback) {
        throw err;
      }
      if (cachedWorkingModel === candidate) {
        cachedWorkingModel = null;
      }
    }
  }

  if (!response || lastModelErr) {
    throw lastModelErr ?? new Error('Gemini Vision request failed.');
  }

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText) as Partial<RoomObjectDetectionResponse>;

  const validFloorMats = ['wood-light', 'wood-dark', 'tile', 'carpet', 'concrete'] as const;
  const floorMaterial = validFloorMats.includes(parsed.floorMaterial as (typeof validFloorMats)[number])
    ? (parsed.floorMaterial as RoomObjectDetectionResponse['floorMaterial'])
    : 'tile';

  const objects = Array.isArray(parsed.objects)
    ? parsed.objects.filter(
        (o): o is RawWallAnchoredObject =>
          Boolean(o) &&
          typeof o.wallIndex === 'number' &&
          typeof o.type === 'string' &&
          (typeof o.confidence !== 'number' || o.confidence >= 0.52)
      )
    : [];

  return {
    ok: true,
    engine: 'gemini-vision',
    modelUsed,
    roomType: typeof parsed.roomType === 'string' && parsed.roomType.trim() ? parsed.roomType.trim() : 'Captured Room',
    floorMaterial,
    floorColor: typeof parsed.floorColor === 'string' && parsed.floorColor.startsWith('#') ? parsed.floorColor : '#d5d8de',
    estimatedRoomWidthM: clampFinite(parsed.estimatedRoomWidthM, 1.8, 12.0),
    estimatedRoomDepthM: clampFinite(parsed.estimatedRoomDepthM, 1.8, 12.0),
    estimatedCeilingHeightCm:
      typeof parsed.estimatedCeilingHeightCm === 'number' && Number.isFinite(parsed.estimatedCeilingHeightCm)
        ? Math.round(Math.max(214, Math.min(434, parsed.estimatedCeilingHeightCm)))
        : undefined,
    objects: objects.slice(0, 20),
  };
}

export interface WallCornerDetectionRequest {
  imageDataUrl: string;
  wallLabel?: string;
}

export interface WallCornerDetectionResponse {
  ok: true;
  engine: 'gemini-vision';
  modelUsed: string;
  tl: { u: number; v: number };
  tr: { u: number; v: number };
  br: { u: number; v: number };
  bl: { u: number; v: number };
  confidence: number;
  ceilingVisible: boolean;
  floorVisible: boolean;
}

function normalizeCornerPt(pt: unknown): { u: number; v: number } | null {
  if (!pt || typeof pt !== 'object') return null;
  const p = pt as { u?: unknown; v?: unknown };
  if (typeof p.u !== 'number' || !Number.isFinite(p.u)) return null;
  if (typeof p.v !== 'number' || !Number.isFinite(p.v)) return null;
  return {
    u: Math.round(Math.max(0.01, Math.min(0.99, p.u)) * 10000) / 10000,
    v: Math.round(Math.max(0.01, Math.min(0.99, p.v)) * 10000) / 10000,
  };
}

export async function detectWallCornersWithGemini(
  req: WallCornerDetectionRequest
): Promise<WallCornerDetectionResponse> {
  if (!req || typeof req.imageDataUrl !== 'string') {
    const err = new Error('A wall photo imageDataUrl is required.') as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }

  const parsedImg = parseDataUrl(req.imageDataUrl);
  if (!parsedImg) {
    const err = new Error('Invalid base64 imageDataUrl.') as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }

  const ai = getAiClient();
  const wallLabel =
    typeof req.wallLabel === 'string' && req.wallLabel.trim()
      ? req.wallLabel.trim().slice(0, 60)
      : 'Room Wall';

  const prompt = [
    `You are a precision architectural photogrammetry & room-layout vision analyzer.`,
    `Locate the 4 exact structural boundary corners of the PRIMARY FRONT-FACING WALL ("${wallLabel}") in this indoor room photograph using normalized image coordinates where u=0 is the left edge, u=1 is the right edge, v=0 is the top edge, and v=1 is the bottom edge.`,
    ``,
    `CORNER DEFINITIONS:`,
    `- tl (Top-Left): Exact point where the primary facing wall meets the CEILING plane on its left structural edge.`,
    `- tr (Top-Right): Exact point where the primary facing wall meets the CEILING plane on its right structural edge.`,
    `- br (Bottom-Right): Exact point where the primary facing wall meets the FLOOR/BASEBOARD plane on its right structural edge.`,
    `- bl (Bottom-Left): Exact point where the primary facing wall meets the FLOOR/BASEBOARD plane on its left structural edge.`,
    ``,
    `CRITICAL ARCHITECTURAL RULES:`,
    `1. CEILING SEAM ACCURACY: Trace the true structural ceiling-wall crease (including dropped soffit/gypsum ceiling edges or painted white ceiling meeting painted wall). Do NOT lock onto picture frames, wall logos, TV tops, door lintels, AC units, or curtain rods.`,
    `2. FLOOR SEAM ACCURACY: Trace the true wall-to-floor baseboard line. If sofas, desks, beds, or potted plants sit in front of the wall, project the floor-wall corner cleanly BEHIND the furniture to where the wall actually hits the floor.`,
    `3. SIDE CORNER ACCURACY: Trace the true left & right room corners where perpendicular side walls meet the primary wall. NEVER snap onto interior vertical wood slats, geometric wall tiles, decorative grooves, doorways, windows, or wall panels.`,
    `4. PARTIALLY CROPPED WALLS: If the primary facing wall extends past the left or right edge of the photo with no side wall visible on that side, place that vertical boundary near u=0.02 (left) or u=0.98 (right). If the ceiling or floor is cropped out of frame, place v near 0.02 (top) or 0.98 (bottom) and set ceilingVisible / floorVisible accordingly.`,
    `5. PERSPECTIVE CONSISTENCY: Keep tl left of tr (tr.u - tl.u >= 0.22), bl left of br (br.u - bl.u >= 0.22), and top above bottom (bl.v - tl.v >= 0.22, br.v - tr.v >= 0.22).`,
    `6. Return confidence in [0.5, 0.99] reflecting how clearly the architectural wall, ceiling, and floor seams are visible.`,
  ].join('\n');

  const pointSchema = {
    type: Type.OBJECT,
    properties: {
      u: { type: Type.NUMBER },
      v: { type: Type.NUMBER },
    },
    required: ['u', 'v'],
  };

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      tl: pointSchema,
      tr: pointSchema,
      br: pointSchema,
      bl: pointSchema,
      confidence: { type: Type.NUMBER },
      ceilingVisible: { type: Type.BOOLEAN },
      floorVisible: { type: Type.BOOLEAN },
    },
    required: ['tl', 'tr', 'br', 'bl', 'confidence', 'ceilingVisible', 'floorVisible'],
  };

  let response: { text?: string } | null = null;
  let modelUsed: string = cachedWorkingModel ?? MODEL_CANDIDATES[0];
  let lastModelErr: unknown = null;

  const orderedCandidates: ModelCandidate[] = cachedWorkingModel
    ? [cachedWorkingModel, ...MODEL_CANDIDATES.filter((m) => m !== cachedWorkingModel)]
    : [...MODEL_CANDIDATES];

  for (const candidate of orderedCandidates) {
    modelUsed = candidate;
    try {
      response = await generateWithRetry(() =>
        ai.models.generateContent({
          model: candidate,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: parsedImg.mimeType,
                  data: parsedImg.data,
                },
              },
              { text: prompt },
            ],
          },
          config: {
            ...getThinkingConfigForModel(candidate),
            responseMimeType: 'application/json',
            responseSchema,
          },
        })
      );
      cachedWorkingModel = candidate;
      lastModelErr = null;
      break;
    } catch (err) {
      lastModelErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback =
        /404|NOT_FOUND|not found|not supported|invalid model|429|RESOURCE_EXHAUSTED/i.test(msg);
      if (!canFallback) {
        throw err;
      }
      if (cachedWorkingModel === candidate) {
        cachedWorkingModel = null;
      }
    }
  }

  if (!response || lastModelErr) {
    throw lastModelErr ?? new Error('Gemini Vision wall corner detection failed.');
  }

  const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<WallCornerDetectionResponse>;
  const tl = normalizeCornerPt(parsed.tl);
  const tr = normalizeCornerPt(parsed.tr);
  const br = normalizeCornerPt(parsed.br);
  const bl = normalizeCornerPt(parsed.bl);

  if (!tl || !tr || !br || !bl) {
    throw new Error('Model returned incomplete wall corner coordinates.');
  }

  const confidence =
    typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
      ? Math.round(Math.max(0.5, Math.min(0.99, parsed.confidence)) * 100) / 100
      : 0.9;

  return {
    ok: true,
    engine: 'gemini-vision',
    modelUsed,
    tl,
    tr,
    br,
    bl,
    confidence,
    ceilingVisible: Boolean(parsed.ceilingVisible),
    floorVisible: Boolean(parsed.floorVisible),
  };
}

