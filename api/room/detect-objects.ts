import {
  detectRoomObjectsWithGemini,
  type RoomObjectDetectionRequest,
} from '../../server/geminiRoomObjects';

const MAX_BODY_BYTES = 4_200_000;

function isFinitePositive(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

export async function POST(request: Request): Promise<Response> {
  try {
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

    const sanitizedPayload: RoomObjectDetectionRequest = {
      roomWidthM: isFinitePositive(payload.roomWidthM, 1.2, 15) ? payload.roomWidthM : 3.6,
      roomDepthM: isFinitePositive(payload.roomDepthM, 1.2, 15) ? payload.roomDepthM : 3.4,
      ceilingHeightCm: isFinitePositive(payload.ceilingHeightCm, 180, 500)
        ? payload.ceilingHeightCm
        : 274,
      wallCount: isFinitePositive(payload.wallCount, 4, 8)
        ? Math.round(payload.wallCount)
        : 4,
      walls: payload.walls.slice(0, 8),
    };

    const result = await detectRoomObjectsWithGemini(sanitizedPayload);
    return Response.json(result, { status: 200 });
  } catch (err) {
    const status =
      typeof (err as { statusCode?: number; status?: number })?.statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : typeof (err as { status?: number })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
    const message =
      err instanceof Error
        ? err.message
        : 'Failed to detect 3D room objects via Gemini Vision.';

    if (status === 503) {
      return Response.json(
        {
          ok: false,
          configured: false,
          objects: [],
          error: message,
        },
        { status: 200 }
      );
    }

    return Response.json(
      {
        ok: false,
        error: status >= 400 && status < 500 ? message : 'Room object detection failed.',
      },
      { status: status >= 400 && status < 600 ? status : 500 }
    );
  }
}
