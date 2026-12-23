const DEV_JWT_FALLBACK =
  "inventorypro_default_jwt_secret_key_2026_change_in_prod";

export const KNOWN_PLACEHOLDER_SECRETS = new Set<string>([
  DEV_JWT_FALLBACK,
  "replace-with-a-strong-random-secret",
  "inventorypro_default_encryption_secret_2026_change_in_prod",
  "replace-with-super-admin-password",
  "e2e-playwright-secret-key-at-least-32-chars",
  "SuperAdmin123!",
  "Admin123!",
  "changeme",
  "password",
]);

export function isPlaceholderSecret(value: string | null | undefined): boolean {
  const trimmed = value?.trim() || "";
  if (!trimmed) return true;
  if (KNOWN_PLACEHOLDER_SECRETS.has(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith("replace-with-") ||
    lower === "changeme" ||
    lower === "password" ||
    lower === "secret" ||
    lower === "admin123" ||
    lower === "admin123!" ||
    lower === "superadmin123!"
  );
}

/** `next build` runs with NODE_ENV=production but has no need of runtime settings. */
export function requiresProductionSettings(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  );
}

/**
 * The key that signs sign-in tokens. Production has no fallback: a made-up key
 * would differ between servers and sign everyone out at each restart.
 */
export function getJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim() || "";
  if (!requiresProductionSettings()) return configured || DEV_JWT_FALLBACK;
  if (!isPlaceholderSecret(configured)) return configured;

  // The desktop app makes one secret per computer for when none is configured.
  const desktopSecret = process.env.INVENTORYPRO_DESKTOP_SECRET?.trim();
  if (desktopSecret) return desktopSecret;

  throw new Error(
    "JWT_SECRET is missing or still a placeholder. Set it to a long random value and keep it the same across restarts.",
  );
}

export function getJwtSigningSecretBytes(): Uint8Array {
  return new TextEncoder().encode(getJwtSecret());
}
