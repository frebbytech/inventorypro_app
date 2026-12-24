import "server-only";
import db from "@/db/knex";

/**
 * True in a desktop app that nobody uses yet. The hosted server never offers this, because there
 * the first visitor can be anyone.
 */
export async function needsFirstStore(): Promise<boolean> {
  if (process.env.INVENTORYPRO_RUNTIME !== "desktop") return false;
  return !(await db("users").first("id"));
}
