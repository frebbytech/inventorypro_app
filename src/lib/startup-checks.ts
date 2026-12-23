import "server-only";
import { resolveDatabasePath } from "@/db/database-url";
import { getJwtSecret, requiresProductionSettings } from "@/lib/env-secrets";

/** Report every missing setting at once, before the server accepts a sale. */
export function assertProductionSettings(): void {
  if (!requiresProductionSettings()) return;

  const problems: string[] = [];
  for (const check of [getJwtSecret, resolveDatabasePath]) {
    try {
      check();
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `InventoryPro cannot start. Fix these server settings:\n- ${problems.join("\n- ")}`,
    );
  }

  if (!process.env.CRON_SECRET?.trim()) {
    console.warn(
      "[startup] CRON_SECRET is missing, so end-of-day reports will not be sent.",
    );
  }
}
