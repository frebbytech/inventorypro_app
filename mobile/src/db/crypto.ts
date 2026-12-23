import { scryptAsync } from "@noble/hashes/scrypt.js";
import * as Crypto from "expo-crypto";

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

/** About 16 MB of memory for each guess, which cheap phones can still spare. */
const SCRYPT = { N: 2 ** 14, r: 8, p: 1, dkLen: 32 };

async function deriveScrypt(password: string, salt: string): Promise<string> {
  return bytesToHex(await scryptAsync(password, hexToBytes(salt), SCRYPT));
}

/** How versions before 1.1.0 stored passwords. Only used to check those once more. */
async function deriveOldHash(password: string, salt: string): Promise<string> {
  let digest = `${salt}:${password}`;
  for (let i = 0; i < 64; i += 1) {
    digest = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `${digest}:${salt}`,
    );
  }
  return digest;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = bytesToHex(Crypto.getRandomBytes(16));
  return `scrypt$${salt}$${await deriveScrypt(password, salt)}`;
}

/** True for a password that was stored the old way and should be saved again. */
export function needsRehash(storedHash: string): boolean {
  return storedHash.startsWith("sha256$");
}

export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const [method, salt, expected, ...rest] = storedHash.split("$");
  if (!salt || !expected || rest.length > 0) return false;
  if (method === "scrypt") {
    return constantTimeEqual(await deriveScrypt(password, salt), expected);
  }
  if (method === "sha256") {
    return constantTimeEqual(await deriveOldHash(password, salt), expected);
  }
  return false;
}

export function generateId(prefix: string): string {
  return `${prefix}-${Crypto.randomUUID()}`;
}

// No 0, O, 1 or I, because staff read receipt numbers out loud.
const RECEIPT_CHARACTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/** A receipt number that no other phone of the store will make, even offline. */
export function generateReceiptNumber(soldAt: Date): string {
  const day = soldAt.toISOString().slice(2, 10).replace(/-/g, "");
  const code = Array.from(
    Crypto.getRandomBytes(6),
    (byte) => RECEIPT_CHARACTERS[byte % RECEIPT_CHARACTERS.length],
  ).join("");
  return `RCP-${day}-${code}`;
}

export function generateSessionToken(): string {
  return `ipm_${Crypto.randomUUID().replace(/-/g, "")}_${Crypto.randomUUID().replace(/-/g, "")}`;
}
