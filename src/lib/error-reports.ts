import "server-only";
import { createHash } from "node:crypto";
import db from "@/db/knex";

export interface ErrorReport {
  source: "server" | "web" | "phone";
  /** The page, screen or address where it happened. */
  place: string;
  error: unknown;
  appVersion?: string;
}

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Take out what can name a person or give access: only what went wrong is of use here. */
export function removePersonalData(text: string): string {
  return text
    .replace(/[^\s@'"<>]+@[^\s@'"<>]+\.[^\s@'"<>]+/g, "[email]")
    .replace(/\b(?:libsql|https?|file):\/\/[^\s'")]+/gi, (url) => url.replace(/[?#].*$|:\/\/[^/@]*@/g, ""))
    .replace(/\?[^\s:'")]*/g, "")
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "'…'")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '"…"')
    .replace(/\b[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}\b/g, "[token]")
    .replace(/\b(?=[\w-]*\d)[\w-]{16,}\b/g, "[id]")
    .replace(/\+?\d[\d\s-]{5,}\d/g, "[number]");
}

function describe(error: unknown): { message: string; stack: string | null } {
  const { name, message, stack } = (error ?? {}) as Partial<Error>;
  const text = typeof message === "string" ? `${name || "Error"}: ${message}` : String(error);
  // The stack repeats the message first. The lines after it only name code.
  const lines = String(stack ?? "")
    .split("\n")
    .filter((line) => /^\s*at |@.*:\d+/.test(line))
    .slice(0, 12);
  return {
    message: removePersonalData(text).slice(0, 300),
    stack: lines.length > 0 ? lines.map((line) => line.trim().slice(0, 200)).join("\n") : null,
  };
}

/** Note an error for the Production Ops page. Never throws, and never holds up an answer for long. */
export async function recordError({ source, place, error, appVersion }: ErrorReport): Promise<void> {
  try {
    const { message, stack } = describe(error);
    const cleanPlace = removePersonalData(place).slice(0, 200);
    const now = Date.now();
    await db("error_reports")
      .insert({
        fingerprint: createHash("sha256")
          .update(JSON.stringify([source, cleanPlace, message]))
          .digest("hex"),
        source,
        place: cleanPlace,
        message,
        stack,
        app_version: appVersion?.slice(0, 40) ?? null,
        first_seen_ms: now,
        last_seen_ms: now,
      })
      .onConflict("fingerprint")
      .merge({
        times: db.raw("error_reports.times + 1"),
        last_seen_ms: now,
        stack,
        app_version: appVersion?.slice(0, 40) ?? null,
      });
  } catch (failure) {
    console.error("[errors] Could not note an error:", failure);
  }
}

export async function deleteOldErrors(): Promise<void> {
  await db("error_reports").where("last_seen_ms", "<", Date.now() - KEEP_MS).del();
}
