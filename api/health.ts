/**
 * Self-contained Vercel health check endpoint.
 */
export async function GET(): Promise<Response> {
  return Response.json(
    {
      ok: true,
      mode: 'local-cv',
    },
    { status: 200 }
  );
}
