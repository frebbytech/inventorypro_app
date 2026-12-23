import { createHash, randomBytes } from "node:crypto";

export const CryptoDigestAlgorithm = { SHA256: "sha256" };
export const digestStringAsync = async (algorithm: string, value: string) =>
  createHash(algorithm).update(value).digest("hex");
export const getRandomBytes = (size: number) => new Uint8Array(randomBytes(size));
export const getRandomBytesAsync = async (size: number) => getRandomBytes(size);
export { randomUUID } from "node:crypto";
