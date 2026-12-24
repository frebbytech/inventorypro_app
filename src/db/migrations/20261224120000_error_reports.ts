import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  // One row for each different error, without personal data. See `src/lib/error-reports.ts`.
  await knex.schema.createTable("error_reports", (table) => {
    table.string("fingerprint", 64).primary();
    table.string("source", 8).notNullable();
    table.string("place", 200).notNullable();
    table.string("message", 300).notNullable();
    table.text("stack").nullable();
    table.string("app_version", 40).nullable();
    table.integer("times").notNullable().defaultTo(1);
    table.integer("first_seen_ms").notNullable();
    table.integer("last_seen_ms").notNullable();
    table.index(["last_seen_ms"], "error_reports_idx_last_seen");
    table.index(["first_seen_ms"], "error_reports_idx_first_seen");
  });
  // When a job last ran or an alert was last sent, for all servers together.
  await knex.schema.createTable("last_runs", (table) => {
    table.string("name", 150).primary();
    table.integer("ran_at_ms").notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("last_runs");
  await knex.schema.dropTable("error_reports");
}
