/**
 * Runtime-safe (Edge & Node compatible) JWT secret resolver.
 * In production, never falls back to a static hardcoded literal secret;
 * if JWT_SECRET is missing or left at a placeholder, generates an ephemeral
 * 256-bit cryptographically random key in memory.
 */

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

const globalForSecrets = globalThis as typeof globalThis & {
  __inventoryProEphemeralJwtSecret?: Uint8Array;
  __inventoryProWarnedEphemeralJwt?: boolean;
};

function generateEphemeralSecretBytes(): Uint8Array {
  if (!globalForSecrets.__inventoryProEphemeralJwtSecret) {
    const bytes = new Uint8Array(32);
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      globalThis.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    globalForSecrets.__inventoryProEphemeralJwtSecret = bytes;
  }
  return globalForSecrets.__inventoryProEphemeralJwtSecret;
}

export function getJwtSigningSecretBytes(): Uint8Array {
  const configured = process.env.JWT_SECRET?.trim() || "";
  const isProduction = process.env.NODE_ENV === "production";

  if (configured && (!isProduction || !isPlaceholderSecret(configured))) {
    return new TextEncoder().encode(configured);
  }

  if (isProduction) {
    if (!globalForSecrets.__inventoryProWarnedEphemeralJwt) {
      globalForSecrets.__inventoryProWarnedEphemeralJwt = true;
      console.warn(
        "[security] JWT_SECRET is missing or uses a development placeholder in production. Using an ephemeral in-memory signing key; configure a persistent JWT_SECRET in your runtime environment.",
      );
    }
    return generateEphemeralSecretBytes();
  }

  return new TextEncoder().encode(configured || DEV_JWT_FALLBACK);
}
