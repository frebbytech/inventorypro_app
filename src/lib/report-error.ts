const MAX_PER_PAGE = 5;
/** Browser messages that are not a fault of the app, or say nothing about it. */
const NOISE = /ResizeObserver loop|^Script error|AbortError|Failed to fetch|Load failed|NetworkError/i;

const reported = new Set<string>();

/** Send an error in the browser to the server, which removes personal data before saving it. */
export function reportBrowserError(error: unknown): void {
  const { name, message, stack, digest } = (error ?? {}) as Partial<Error> & { digest?: string };
  const text = typeof message === "string" ? message : String(error);
  // An error with a digest happened on the server, which has noted it already.
  if (digest || NOISE.test(`${name}: ${text}`)) return;
  if (reported.has(text) || reported.size >= MAX_PER_PAGE) return;
  reported.add(text);
  void fetch("/api/errors", {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "web",
      place: window.location.pathname.slice(0, 500),
      name: name?.slice(0, 100),
      message: text.slice(0, 2000),
      stack: stack?.slice(0, 6000),
    }),
  }).catch(() => {});
}
