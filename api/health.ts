export async function GET(): Promise<Response> {
  return Response.json({
    ok: true,
    mode: 'hybrid-gemini-vision',
    runtime: 'vercel-serverless',
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  });
}
