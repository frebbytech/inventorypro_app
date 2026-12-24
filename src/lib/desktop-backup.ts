import "server-only";
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import db from "@/db/knex";

const KEEP = 14;
const FILE_NAME = /^inventory-\d{4}-\d{2}-\d{2}\.db$/;

/**
 * Copy the desktop app's database once a day, before a new version changes it. The copies are on
 * the same computer, so they help against mistakes and not against a lost computer.
 */
export async function backUpDesktopDatabase(now = new Date()): Promise<void> {
  const folder = process.env.INVENTORYPRO_BACKUP_DIR;
  if (!folder) return;
  try {
    const tables = await db("sqlite_master").where("type", "table").limit(1);
    const file = path.join(folder, `inventory-${now.toISOString().slice(0, 10)}.db`);
    if (tables.length === 0 || existsSync(file)) return;
    await db.raw("VACUUM INTO ?", [file]);
    const copies = (await readdir(folder)).filter((name) => FILE_NAME.test(name)).sort();
    for (const name of copies.slice(0, -KEEP)) await rm(path.join(folder, name));
  } catch (error) {
    // A full disk must not keep the shop from selling.
    console.error("[backup] Could not copy the database:", error);
  }
}
