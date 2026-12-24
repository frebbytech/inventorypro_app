import "server-only";
import db from "@/db/knex";
import { generateId } from "@/utils/generator";

export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const HISTORY_MS = 24 * 60 * 60 * 1000;

type AttemptKind =
  | "sign_in_account"
  | "sign_in_address"
  | "code_sent"
  | "code_entered"
  | "password_change"
  | "contact_form"
  | "error_report";

export interface Attempt {
  /** False when there were already too many. The refused attempt itself is not counted. */
  allowed: boolean;
  /** Attempts in the last 15 minutes, with this one. */
  count: number;
  /** Take this attempt out of the count, because it turned out to be a good one. */
  forget: () => Promise<void>;
}

/**
 * Count an attempt in the database, which all servers share. It is written before the
 * password or code is checked, so that guesses sent at the same time count too.
 */
export async function registerAttempt(
  kind: AttemptKind,
  subject: string,
  limit: number,
): Promise<Attempt> {
  const id = generateId();
  const now = Date.now();
  const key = subject.slice(0, 255);

  await db("auth_attempts").where("created_at_ms", "<", now - HISTORY_MS).del();
  await db("auth_attempts").insert({ id, kind, subject: key, created_at_ms: now });
  const row = await db("auth_attempts")
    .where({ kind, subject: key })
    .andWhere("created_at_ms", ">=", now - ATTEMPT_WINDOW_MS)
    .count({ total: "id" })
    .first();
  const count = Number(row?.total ?? 0);

  const forget = async () => {
    await db("auth_attempts").where("id", id).del();
  };
  if (count > limit) await forget();
  return { allowed: count <= limit, count, forget };
}

export async function clearAttempts(kind: AttemptKind, subjects: string[]): Promise<void> {
  if (subjects.length === 0) return;
  await db("auth_attempts").where("kind", kind).whereIn("subject", subjects).del();
}
