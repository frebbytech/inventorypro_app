import type { Knex } from "knex";

const COLUMNS = {
  members_can_refund: "INTEGER NOT NULL DEFAULT 0",
  members_can_adjust_stock: "INTEGER NOT NULL DEFAULT 0",
  member_discount_limit_percent:
    "INTEGER NOT NULL DEFAULT 10 CHECK (member_discount_limit_percent BETWEEN 0 AND 100)",
};

/** What each store lets its cashiers do. Admins can always do everything. */
export async function up(knex: Knex): Promise<void> {
  for (const [column, definition] of Object.entries(COLUMNS)) {
    await knex.raw(`ALTER TABLE settings ADD COLUMN ${column} ${definition}`);
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const column of Object.keys(COLUMNS)) {
    await knex.raw(`ALTER TABLE settings DROP COLUMN ${column}`);
  }
}
