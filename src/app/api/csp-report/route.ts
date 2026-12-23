const MAX_REPORT_LENGTH = 4000;

/** Browsers post here what the planned Content-Security-Policy would have blocked. */
export async function POST(req: Request) {
  const report = (await req.text()).slice(0, MAX_REPORT_LENGTH);
  console.warn("[security] Content-Security-Policy report:", report);
  return new Response(null, { status: 204 });
}
