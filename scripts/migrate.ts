/**
 * Database changes, run once per release and never while customers are being served.
 *
 *   npm run db:migrate    apply the changes that are missing
 *   npm run db:status     list them without applying
 *   npm run db:rollback   undo the most recent one
 *   npm run db:unlock     after a run that was stopped halfway
 *
 * `npm run build` runs `release`, which only does something in a Vercel production
 * build. If it fails, the build fails and the previous version stays online.
 */
import knex from "knex";
import {
  listPendingMigrations,
  releaseMigrationLock,
  rollBackLastMigration,
  runMigrations,
} from "../src/db/migrate";

async function main(command: string): Promise<void> {
  if (command === "release") {
    if (process.env.VERCEL_ENV !== "production") {
      console.log("[migrate] Not a production release, so the database is left alone.");
      return;
    }
    command = "latest";
    // With this, a missing or wrong database address stops the release. Without it,
    // the changes would go to an empty local file.
    Object.assign(process.env, { NODE_ENV: "production" });
  }

  const { default: config } = await import("../knexfile");
  const db = knex(config);
  try {
    if (command === "latest") {
      const completed = await runMigrations(db);
      console.log(
        completed.length > 0
          ? `[migrate] Applied:\n- ${completed.join("\n- ")}`
          : "[migrate] The database is up to date.",
      );
    } else if (command === "status") {
      const pending = await listPendingMigrations(db);
      console.log(
        pending.length > 0
          ? `[migrate] Not applied yet:\n- ${pending.join("\n- ")}`
          : "[migrate] The database is up to date.",
      );
    } else if (command === "rollback") {
      const undone = await rollBackLastMigration(db);
      console.log(`[migrate] Undone: ${undone.join(", ") || "nothing"}`);
    } else if (command === "unlock") {
      await releaseMigrationLock(db);
      console.log("[migrate] Lock removed.");
    } else {
      throw new Error(`Unknown command "${command}".`);
    }
  } finally {
    await db.destroy();
  }
}

main(process.argv[2] ?? "latest").catch((error) => {
  console.error("[migrate] Failed:", error);
  process.exitCode = 1;
});
