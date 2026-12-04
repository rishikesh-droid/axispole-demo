import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  detectRoomObjectsWithGemini,
  detectWallCornersWithGemini,
  type RoomObjectDetectionRequest,
  type WallCornerDetectionRequest,
} from './server/geminiRoomObjects';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      mode: 'hybrid-gemini-vision',
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  app.post('/api/room/detect-objects', async (req: Request, res: Response) => {
    try {
      const payload = req.body as RoomObjectDetectionRequest;
      const result = await detectRoomObjectsWithGemini(payload);
      res.json(result);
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
        res.status(200).json({
          ok: false,
          configured: false,
          objects: [],
          error: message,
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 500).json({
        ok: false,
        error: message,
      });
    }
  });

  app.post('/api/room/detect-wall-corners', async (req: Request, res: Response) => {
    try {
      const payload = req.body as WallCornerDetectionRequest;
      const result = await detectWallCornersWithGemini(payload);
      res.json(result);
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
          : 'Failed to detect wall and ceiling corners via Gemini Vision.';
      if (status === 503) {
        res.status(200).json({
          ok: false,
          configured: false,
          error: message,
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 500).json({
        ok: false,
        error: message,
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AxisPole Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start AxisPole Studio server:', err);
  process.exit(1);
});
