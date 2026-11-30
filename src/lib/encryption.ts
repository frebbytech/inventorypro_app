import crypto from "crypto";
import { isPlaceholderSecret } from "@/lib/env-secrets";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // 96-bit IV for GCM
const AUTH_TAG_LENGTH = 16;
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;
const HEX_REGEX = /^[0-9a-fA-F]+$/;
const DEV_ENCRYPTION_FALLBACK =
  "inventorypro_default_encryption_secret_2026_change_in_prod";

const globalForEncryption = globalThis as typeof globalThis & {
  __inventoryProEphemeralEncKey?: Buffer;
  __inventoryProWarnedEphemeralEnc?: boolean;
};

function getEphemeralProductionKey(): Buffer {
  if (!globalForEncryption.__inventoryProEphemeralEncKey) {
    globalForEncryption.__inventoryProEphemeralEncKey = crypto.randomBytes(32);
  }
  return globalForEncryption.__inventoryProEphemeralEncKey;
}

function getKey(): Buffer {
  const isProduction = process.env.NODE_ENV === "production";
  const rawKey = process.env.ENCRYPTION_KEY?.trim() || "";

  if (rawKey && (!isProduction || !isPlaceholderSecret(rawKey))) {
    if (HEX_64_REGEX.test(rawKey)) {
      return Buffer.from(rawKey, "hex");
    }
    return crypto.createHash("sha256").update(rawKey, "utf8").digest();
  }

  const jwtSecret = process.env.JWT_SECRET?.trim() || "";
  if (jwtSecret && (!isProduction || !isPlaceholderSecret(jwtSecret))) {
    return crypto
      .createHash("sha256")
      .update(`inventorypro-aes-gcm-v1:${jwtSecret}`, "utf8")
      .digest();
  }

  if (isProduction) {
    if (!globalForEncryption.__inventoryProWarnedEphemeralEnc) {
      globalForEncryption.__inventoryProWarnedEphemeralEnc = true;
      console.warn(
        "[security] ENCRYPTION_KEY is missing or uses a development placeholder in production. Using an ephemeral in-memory key; configure a persistent 64-char hex ENCRYPTION_KEY in your runtime environment.",
      );
    }
    return getEphemeralProductionKey();
  }

  return crypto
    .createHash("sha256")
    .update(DEV_ENCRYPTION_FALLBACK, "utf8")
    .digest();
}

/**
 * Encrypt a plaintext string. Returns format: iv:authTag:ciphertext (hex)
 */
export function encrypt(plaintext: string): string {
  if (!plaintext) return "";
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString(
    "hex"
  )}:${encrypted.toString("hex")}`;
}

/**
 * Decrypt a value produced by encrypt().
 */
export function decrypt(encryptedValue: string): string {
  if (!encryptedValue || typeof encryptedValue !== "string") return "";
  try {
    const parts = encryptedValue.trim().split(":");
    if (parts.length !== 3) return "";
    const [ivHex, authTagHex, ciphertextHex] = parts;
    if (
      !ivHex ||
      !authTagHex ||
      !ciphertextHex ||
      ivHex.length !== IV_LENGTH * 2 ||
      authTagHex.length !== AUTH_TAG_LENGTH * 2 ||
      ciphertextHex.length % 2 !== 0 ||
      !HEX_REGEX.test(ivHex) ||
      !HEX_REGEX.test(authTagHex) ||
      !HEX_REGEX.test(ciphertextHex)
    ) {
      return "";
    }

    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(authTagHex, "hex");
    const ciphertext = Buffer.from(ciphertextHex, "hex");
    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}

/**
 * Mask a secret for display (e.g., "••••••••a1b2").
 */
export function maskSecret(value: string | null | undefined): string {
  if (!value) return "";
  const last4 = value.slice(-4);
  return `••••••••${last4}`;
}