import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

interface WallDetectionInput {
  wallId?: string;
  wallIndex: number;
  label: string;
  lengthM: number;
  centerX: number;
  centerZ: number;
  normalX: number;
  normalZ: number;
  imageDataUrl: string;
}

interface RoomObjectDetectionRequest {
  roomWidthM: number;
  roomDepthM: number;
  ceilingHeightCm: number;
  wallCount: number;
  walls: WallDetectionInput[];
}

interface RawWallAnchoredObject {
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

const MAX_BODY_BYTES = 4_200_000;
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
  // gemini-2.5-flash enables slow dynamic thinking by default unless thinkingBudget is 0
  return { thinkingConfig: { thinkingBudget: 0 } };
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

function isFinitePositive(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

function clampFinite(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.max(min, Math.min(max, v)) * 100) / 100;
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl.trim());
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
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

/**
 * Self-contained Vercel Serverless Function (zero relative ESM imports to avoid ERR_MODULE_NOT_FOUND
 * under package.json "type": "module"). Uses server-side GEMINI_API_KEY only.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return Response.json(
        {
          ok: false,
          configured: false,
          objects: [],
          error: 'GEMINI_API_KEY is not configured in Vercel Environment Variables.',
        },
        { status: 200 }
      );
    }

    const contentLength = Number(request.headers.get('content-length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return Response.json(
        { ok: false, error: 'Uploaded wall payload is too large. Please upload up to 8 wall photos.' },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return Response.json(
        { ok: false, error: 'Uploaded wall payload is too large. Please upload up to 8 wall photos.' },
        { status: 413 }
      );
    }

    let payload: Partial<RoomObjectDetectionRequest>;
    try {
      payload = JSON.parse(rawText) as Partial<RoomObjectDetectionRequest>;
    } catch {
      return Response.json(
        { ok: false, error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      !Array.isArray(payload.walls) ||
      payload.walls.length === 0 ||
      payload.walls.length > 8
    ) {
      return Response.json(
        { ok: false, error: 'Between 1 and 8 captured wall photos are required.' },
        { status: 400 }
      );
    }

    const roomWidthM = isFinitePositive(payload.roomWidthM, 1.2, 15) ? payload.roomWidthM : 3.6;
    const roomDepthM = isFinitePositive(payload.roomDepthM, 1.2, 15) ? payload.roomDepthM : 3.4;
    const ceilingHeightCm = isFinitePositive(payload.ceilingHeightCm, 180, 500)
      ? payload.ceilingHeightCm
      : 274;
    const wallCount = isFinitePositive(payload.wallCount, 4, 8) ? Math.round(payload.wallCount) : 4;

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    const wallDescriptions: string[] = [];

    for (const wall of payload.walls.slice(0, 8)) {
      if (!wall || typeof wall.imageDataUrl !== 'string') continue;
      const parsedImg = parseDataUrl(wall.imageDataUrl);
      if (!parsedImg) continue;
      wallDescriptions.push(
        `- wallIndex ${wall.wallIndex} ("${wall.label}", initial rough width ${Number(wall.lengthM || 3.5).toFixed(2)}m)`
      );
      parts.push({ text: `Photo for wallIndex ${wall.wallIndex} — ${wall.label}:` });
      parts.push({
        inlineData: {
          mimeType: parsedImg.mimeType,
          data: parsedImg.data,
        },
      });
    }

    if (wallDescriptions.length === 0) {
      return Response.json(
        { ok: false, error: 'No valid base64 wall photos were provided.' },
        { status: 400 }
      );
    }

    const prompt = [
      `You are an expert architectural 3D spatial analyzer for a pole-dance studio and home room configurator.`,
      `The user uploaded ${wallDescriptions.length} wall photo(s) of a ${wallCount}-sided room (initial rough guess: ${roomWidthM.toFixed(2)}m wide × ${roomDepthM.toFixed(2)}m deep × ${(ceilingHeightCm / 100).toFixed(2)}m ceiling).`,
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

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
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

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      roomType?: string;
      floorMaterial?: string;
      floorColor?: string;
      estimatedRoomWidthM?: number;
      estimatedRoomDepthM?: number;
      estimatedCeilingHeightCm?: number;
      objects?: RawWallAnchoredObject[];
    };

    const validFloorMats = ['wood-light', 'wood-dark', 'tile', 'carpet', 'concrete'] as const;
    const floorMaterial = validFloorMats.includes(
      parsed.floorMaterial as (typeof validFloorMats)[number]
    )
      ? (parsed.floorMaterial as (typeof validFloorMats)[number])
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

    return Response.json(
      {
        ok: true,
        engine: 'gemini-vision',
        modelUsed,
        roomType:
          typeof parsed.roomType === 'string' && parsed.roomType.trim()
            ? parsed.roomType.trim()
            : 'Captured Room',
        floorMaterial,
        floorColor:
          typeof parsed.floorColor === 'string' && parsed.floorColor.startsWith('#')
            ? parsed.floorColor
            : '#d5d8de',
        estimatedRoomWidthM: clampFinite(parsed.estimatedRoomWidthM, 1.8, 12.0),
        estimatedRoomDepthM: clampFinite(parsed.estimatedRoomDepthM, 1.8, 12.0),
        estimatedCeilingHeightCm:
          typeof parsed.estimatedCeilingHeightCm === 'number' &&
          Number.isFinite(parsed.estimatedCeilingHeightCm)
            ? Math.round(Math.max(214, Math.min(434, parsed.estimatedCeilingHeightCm)))
            : undefined,
        objects: objects.slice(0, 20),
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Failed to detect 3D room objects via Gemini Vision.';
    return Response.json(
      {
        ok: false,
        error: message,
      },
      { status: 500 }
    );
  }
}
