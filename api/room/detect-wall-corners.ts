import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

interface DetectWallCornersRequest {
  imageDataUrl: string;
  wallLabel?: string;
}

interface CornerPoint {
  u: number;
  v: number;
}

interface RawCornerResponse {
  tl?: CornerPoint;
  tr?: CornerPoint;
  br?: CornerPoint;
  bl?: CornerPoint;
  confidence?: number;
  ceilingVisible?: boolean;
  floorVisible?: boolean;
}

const MAX_BODY_BYTES = 2_200_000;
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
      await new Promise((r) => setTimeout(r, 350 * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
}

function clamp01(v: unknown, min = 0.01, max = 0.99): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.round(Math.max(min, Math.min(max, v)) * 10000) / 10000;
}

function normalizeCornerPoint(pt: unknown): CornerPoint | null {
  if (!pt || typeof pt !== 'object') return null;
  const p = pt as { u?: unknown; v?: unknown };
  const u = clamp01(p.u);
  const v = clamp01(p.v);
  if (u === null || v === null) return null;
  return { u, v };
}

/**
 * Self-contained Vercel Serverless Function (zero relative ESM imports to avoid ERR_MODULE_NOT_FOUND
 * under package.json "type": "module"). Uses server-side GEMINI_API_KEY only.
 * Detects exact architectural wall-to-ceiling, wall-to-floor, and wall-to-wall corner points.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return Response.json(
        {
          ok: false,
          configured: false,
          error: 'GEMINI_API_KEY is not configured in Vercel Environment Variables.',
        },
        { status: 200 }
      );
    }

    const contentLength = Number(request.headers.get('content-length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return Response.json(
        { ok: false, error: 'Wall photo payload is too large.' },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return Response.json(
        { ok: false, error: 'Wall photo payload is too large.' },
        { status: 413 }
      );
    }

    let payload: Partial<DetectWallCornersRequest>;
    try {
      payload = JSON.parse(rawText) as Partial<DetectWallCornersRequest>;
    } catch {
      return Response.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    if (!payload || typeof payload.imageDataUrl !== 'string') {
      return Response.json({ ok: false, error: 'A wall photo imageDataUrl is required.' }, { status: 400 });
    }

    const parsedImg = parseDataUrl(payload.imageDataUrl);
    if (!parsedImg) {
      return Response.json({ ok: false, error: 'Invalid base64 imageDataUrl.' }, { status: 400 });
    }

    const wallLabel =
      typeof payload.wallLabel === 'string' && payload.wallLabel.trim()
        ? payload.wallLabel.trim().slice(0, 60)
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

    const parsed = JSON.parse((response.text ?? '{}').trim()) as RawCornerResponse;
    const tl = normalizeCornerPoint(parsed.tl);
    const tr = normalizeCornerPoint(parsed.tr);
    const br = normalizeCornerPoint(parsed.br);
    const bl = normalizeCornerPoint(parsed.bl);

    if (!tl || !tr || !br || !bl) {
      return Response.json(
        { ok: false, error: 'Model returned incomplete wall corner coordinates.' },
        { status: 200 }
      );
    }

    const confidence =
      typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? Math.round(Math.max(0.5, Math.min(0.99, parsed.confidence)) * 100) / 100
        : 0.9;

    return Response.json(
      {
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
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to detect wall and ceiling corners via Gemini Vision.';
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
