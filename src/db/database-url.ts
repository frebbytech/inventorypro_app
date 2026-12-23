import path from "path";

function isMalformedOrExpiredJwt(token: string): boolean {
  if (!token.startsWith("eyJ")) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return true;
  }
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    if (typeof payload?.exp === "number" && payload.exp * 1000 < Date.now()) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * In production, sales written to a stray local file would look saved and then
 * vanish, so a wrong setting stops the server. The desktop app keeps its data locally.
 */
function fallBackToLocal(problem: string, localFallbackUrl: string): string {
  const mustNotFallBack =
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build" &&
    process.env.INVENTORYPRO_RUNTIME !== "desktop";
  if (mustNotFallBack) {
    throw new Error(problem);
  }
  if (process.env.DATABASE_URL || process.env.TURSO_DATABASE_URL) {
    console.warn(`[db] ${problem} Using ${localFallbackUrl} instead.`);
  }
  return localFallbackUrl;
}

export const resolveDatabasePath = (): string => {
  const rawUrl =
    process.env.DATABASE_URL || process.env.TURSO_DATABASE_URL || "";

  const authToken = (
    process.env.DATABASE_AUTH_TOKEN ||
    process.env.TURSO_AUTH_TOKEN ||
    ""
  ).trim();

  const isVercel = Boolean(process.env.VERCEL);
  const localFallbackPath = isVercel
    ? "/tmp/inventory_pro.db"
    : path.resolve("./inventory_pro.db");
  const localFallbackUrl = `file:${localFallbackPath}`;
  let finalUrl = rawUrl.trim();

  // If no custom URL/path is provided, default to local SQLite/LibSQL database
  if (!finalUrl) {
    return fallBackToLocal("DATABASE_URL is missing.", localFallbackUrl);
  }

  // Check if it's already a valid protocol scheme
  const isRemoteScheme =
    finalUrl.startsWith("libsql://") ||
    finalUrl.startsWith("https://") ||
    finalUrl.startsWith("http://") ||
    finalUrl.startsWith("wss://") ||
    finalUrl.startsWith("ws://");

  const isProtocolUri =
    isRemoteScheme || finalUrl.startsWith("file:") || finalUrl === ":memory:";

  if (!isProtocolUri) {
    // Normalize relative or absolute system filesystem paths to file: URI
    const resolvedPath = path.resolve(finalUrl);
    finalUrl = `file:${resolvedPath}`;
  }

  if (isVercel && !isRemoteScheme) {
    return fallBackToLocal(
      "DATABASE_URL points to a local file, which Vercel deletes. Use a remote database.",
      finalUrl,
    );
  }

  // Remote Turso/libSQL endpoints require a valid auth token; without one every query returns HTTP 400/401.
  // Fall back to the local SQLite database if a remote URL has a missing, truncated, or expired token.
  const isLocalHost =
    /^(https?|wss?|libsql):\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(
      finalUrl,
    );
  const inlineMatch = finalUrl.match(/[?&]authToken=([^&]+)/);
  const inlineToken = inlineMatch ? decodeURIComponent(inlineMatch[1]) : "";
  const effectiveToken = inlineToken || authToken;

  if (isRemoteScheme && !isLocalHost) {
    if (!effectiveToken) {
      return fallBackToLocal(
        "DATABASE_AUTH_TOKEN is missing for the remote database.",
        localFallbackUrl,
      );
    }
    if (isMalformedOrExpiredJwt(effectiveToken)) {
      return fallBackToLocal(
        "DATABASE_AUTH_TOKEN is damaged or has expired.",
        localFallbackUrl,
      );
    }
  }

  // Inject authToken if provided and not already present in the connection string
  if (authToken && !inlineMatch) {
    const separator = finalUrl.includes("?") ? "&" : "?";
    finalUrl = `${finalUrl}${separator}authToken=${encodeURIComponent(authToken)}`;
  }

  return finalUrl;
};
