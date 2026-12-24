import "server-only";
import db from "@/db/knex";

/**
 * True for one caller at most every `everyMs`, however many servers ask. Use it to run a job or
 * send an alert only now and then.
 */
export async function claimRun(name: string, everyMs: number): Promise<boolean> {
  const now = Date.now();
  const taken = await db("last_runs")
    .where("name", name)
    .where("ran_at_ms", "<=", now - everyMs)
    .update({ ran_at_ms: now });
  if (taken > 0) return true;
  const added = await db("last_runs")
    .insert({ name, ran_at_ms: now })
    .onConflict("name")
    .ignore()
    .returning("name");
  return added.length > 0;
}
