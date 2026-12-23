import type { Knex } from "knex";

/**
 * A sale keeps its own record when it is undone, and `refunds` says who did it, when
 * and why. `status` has a fixed list of values that SQLite cannot extend without
 * rebuilding the table, so it stays "failed" and `reversal` tells the two apart.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("refunds", (table) => {
    table.string("id", 64).primary();
    table.string("tenant_id", 64).notNullable();
    // One refund for each sale: the app refunds a sale as a whole.
    table.string("sale_id", 36).notNullable().unique();
    table.string("kind", 16).notNullable().checkIn(["refunded", "cancelled"]);
    table.integer("amount_pesewas").notNullable();
    table.text("reason").notNullable();
    table.boolean("restocked").notNullable();
    // No foreign key, so the record survives when the employee's account is removed.
    table.string("user_id", 36).nullable();
    table.string("user_name", 200).notNullable();
    table.timestamp("created_at").notNullable();
    table.index(["tenant_id", "created_at"], "refunds_idx_tenant_created");
  });
  await knex.raw(
    `ALTER TABLE sales ADD COLUMN reversal TEXT CHECK (reversal IN ('refunded', 'cancelled'))`,
  );

  // Refunds made so far are only written down inside the sale's own details.
  await knex.raw(`
    INSERT INTO refunds
      (id, tenant_id, sale_id, kind, amount_pesewas, reason, restocked, user_id, user_name, created_at)
    SELECT
      'refund-' || s.id,
      s.tenant_id,
      s.id,
      'refunded',
      CAST(ROUND(s.total_amount * 100) AS INTEGER),
      COALESCE(NULLIF(json_extract(s.details, '$.refundReason'), ''), 'Customer refund'),
      1,
      u.id,
      COALESCE(json_extract(s.details, '$.refundedBy'), 'Unknown'),
      COALESCE(json_extract(s.details, '$.refundedAt'), s.updated_at, s.created_at)
    FROM sales s
    LEFT JOIN users u
      ON u.tenant_id = s.tenant_id
      AND u.username = json_extract(s.details, '$.refundedBy')
    WHERE s.status = 'failed'
      AND json_valid(s.details)
      AND json_extract(s.details, '$.refunded') = 1`);
  await knex.raw(
    `UPDATE sales SET reversal = 'refunded' WHERE id IN (SELECT sale_id FROM refunds)`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE sales DROP COLUMN reversal`);
  await knex.schema.dropTable("refunds");
}
