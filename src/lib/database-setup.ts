import "server-only";
import db from "@/db/knex";
import { resolveDatabasePath } from "@/db/database-url";
import { listPendingMigrations, runMigrations } from "@/db/migrate";
import { backUpDesktopDatabase } from "@/lib/desktop-backup";

/**
 * The desktop app and a developer's machine have their own database file, so they
 * update it when they start. A shared database is only changed by a release
 * (`scripts/migrate.ts`), because many servers start at once there.
 */
export async function prepareDatabase(): Promise<void> {
  const isServedToMany =
    process.env.NODE_ENV === "production" &&
    process.env.INVENTORYPRO_RUNTIME !== "desktop";
  if (!isServedToMany && resolveDatabasePath().startsWith("file:")) {
    await backUpDesktopDatabase();
    await runMigrations(db);
    return;
  }

  const pending = await listPendingMigrations(db).catch((error) => {
    console.error("[startup] Could not check the database version:", error);
    return [];
  });
  if (pending.length > 0) {
    console.error(
      `[startup] The database misses changes that this version needs: ${pending.join(", ")}. Run "npm run db:migrate".`,
    );
  }
}
