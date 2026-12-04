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
  roomType: string;
  floorMaterial: 'wood-light' | 'wood-dark' | 'tile' | 'carpet' | 'concrete';
  floorColor: string;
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

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl.trim());
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets to enable AI 3D object detection.'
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

async function generateWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = /429|500|502|503|504|UNAVAILABLE|RESOURCE_EXHAUSTED|timeout/i.test(msg);
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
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
      `- wallIndex ${wall.wallIndex} ("${wall.label}", width ${wall.lengthM.toFixed(2)}m)`
    );
    parts.push({
      text: `Photo for wallIndex ${wall.wallIndex} — ${wall.label} (wall width ≈ ${wall.lengthM.toFixed(2)}m, room ceiling ≈ ${(req.ceilingHeightCm / 100).toFixed(2)}m):`,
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
    `Room bounding size: ${req.roomWidthM.toFixed(2)}m wide × ${req.roomDepthM.toFixed(2)}m deep × ${(req.ceilingHeightCm / 100).toFixed(2)}m ceiling (${req.wallCount}-sided room).`,
    `Captured wall photos:\n${wallDescriptions.join('\n')}`,
    ``,
    `TASK: Identify ONLY the REAL freestanding or protruding physical 3D furniture & interior objects clearly visible in these photos so we can render them as 3D models inside the room and compute safe dance-pole clearance around them.`,
    ``,
    `STRICT RULES:`,
    `1. ONLY include real objects actually visible in the photos. NEVER invent, guess, or hallucinate furniture that is not clearly visible. If the room is empty (bare walls/floor/doors/windows only), return an empty "objects": [] array!`,
    `2. DO NOT include doors, windows, curtains, wall switches, posters, ceiling lights, or flat wall trim — the real wall photos already show those flat on the wall.`,
    `3. Allowed object "type" values ONLY: ${ALLOWED_TYPES.join(', ')}.`,
    `4. For each detected object, report its position relative to the wall photo where it is most clearly centered:`,
    `   - wallIndex: integer index of that wall photo from the list above.`,
    `   - alongWallFrac: number from 0.08 (far left of that wall) to 0.92 (far right of that wall).`,
    `   - distanceFromWallM: how far the object's center protrudes inward from that wall into the room in meters (e.g. 0.30 for a shelf/cabinet against the wall, 0.45 for a desk/sofa against the wall, 0.95 for a bed/table pulled out into the room).`,
    `   - widthM, depthM, heightM: realistic physical dimensions in meters matching the photo proportions relative to ceiling height ${(req.ceilingHeightCm / 100).toFixed(2)}m.`,
    `   - elevationM: 0 for floor-standing items, or >0.5 only for wall-mounted upper cupboards/shelves.`,
    `   - facingOffsetDeg: 0 when the object's front faces straight into the room away from its wall, 90 / -90 / 180 if rotated.`,
    `   - primaryColor & secondaryColor: accurate hex colors sampled from the photo (e.g. "#8b6547").`,
    `   - confidence: 0.5 to 1.0 (omit anything below 0.55).`,
    `5. Avoid duplicates if the same corner item appears partially in two adjacent wall photos — report it once on the wall where it is most visible.`,
    `6. Also classify the room's floorMaterial ("wood-light" | "wood-dark" | "tile" | "carpet" | "concrete"), floorColor hex, and concise roomType (e.g. "Home Office", "Bedroom", "Living Room", "Empty Studio", "Hallway").`,
  ].join('\n');

  parts.push({ text: prompt });

  const response = await generateWithRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: { parts },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            roomType: { type: Type.STRING },
            floorMaterial: {
              type: Type.STRING,
              description: 'One of wood-light, wood-dark, tile, carpet, concrete',
            },
            floorColor: { type: Type.STRING, description: 'Hex color string like #d4cfc7' },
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
          required: ['roomType', 'floorMaterial', 'floorColor', 'objects'],
        },
      },
    })
  );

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
          (typeof o.confidence !== 'number' || o.confidence >= 0.55)
      )
    : [];

  return {
    ok: true,
    engine: 'gemini-vision',
    roomType: typeof parsed.roomType === 'string' && parsed.roomType.trim() ? parsed.roomType.trim() : 'Captured Room',
    floorMaterial,
    floorColor: typeof parsed.floorColor === 'string' && parsed.floorColor.startsWith('#') ? parsed.floorColor : '#d5d8de',
    objects: objects.slice(0, 20),
  };
}
