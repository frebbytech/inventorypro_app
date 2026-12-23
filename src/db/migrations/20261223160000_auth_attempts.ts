import type { Knex } from "knex";

/** Counted in the database, because each server only sees part of the attempts. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("auth_attempts", (table) => {
    table.string("id", 64).primary();
    table.string("kind", 32).notNullable();
    table.string("subject", 255).notNullable();
    table.integer("created_at_ms").notNullable();
    table.index(["kind", "subject", "created_at_ms"], "auth_attempts_idx_subject");
    table.index(["created_at_ms"], "auth_attempts_idx_created");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("auth_attempts");
}
