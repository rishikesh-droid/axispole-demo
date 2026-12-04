/**
 * Self-contained Vercel health check endpoint so users can verify whether GEMINI_API_KEY
 * is active in the deployed Vercel environment (never exposes the key itself).
 */
export async function GET(): Promise<Response> {
  return Response.json(
    {
      ok: true,
      mode: 'hybrid-gemini-vision',
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    },
    { status: 200 }
  );
}
