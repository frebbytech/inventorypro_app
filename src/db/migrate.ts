import type { Knex } from "knex";
import { migrations, migrationSource } from "./migrations";

const migrationConfig: Knex.MigratorConfig = {
  migrationSource,
  // Databases made by older desktop versions list files that no longer exist.
  disableMigrationsListValidation: true,
};

export async function runMigrations(db: Knex): Promise<string[]> {
  const [, completed] = await db.migrate.latest(migrationConfig);
  return completed;
}

/** Undo the most recent migration, one at a time. */
export async function rollBackLastMigration(db: Knex): Promise<string[]> {
  const [, undone] = await db.migrate.down(migrationConfig);
  return undone;
}

/** For a run that was killed halfway and left its lock behind. */
export async function releaseMigrationLock(db: Knex): Promise<void> {
  await db.migrate.forceFreeMigrationsLock(migrationConfig);
}

export async function listPendingMigrations(db: Knex): Promise<string[]> {
  if (!(await db.schema.hasTable("knex_migrations"))) {
    return migrations.map((migration) => migration.name);
  }
  const done = await db("knex_migrations").pluck("name");
  return migrations
    .map((migration) => migration.name)
    .filter((name) => !done.includes(name));
}
