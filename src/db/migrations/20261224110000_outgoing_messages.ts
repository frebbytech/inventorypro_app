import type { Knex } from "knex";

/** Emails, SMS and push notifications that wait to be sent. See `src/lib/outbox.ts`. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("outgoing_messages", (table) => {
    table.string("id", 36).primary();
    table.string("tenant_id", 64).notNullable();
    table.string("channel", 8).notNullable();
    table.check("channel IN ('email', 'sms', 'push')");
    // Emptied once it is sent, because it holds names, addresses and phone numbers.
    table.text("content").nullable();
    table.integer("recipients").notNullable().defaultTo(1);
    table.string("broadcast_id", 36).nullable();
    table.string("status", 8).notNullable().defaultTo("queued");
    table.check("status IN ('queued', 'sending', 'sent', 'failed')");
    table.integer("attempts").notNullable().defaultTo(0);
    /** When to try next, or when another server may take over one that stopped halfway. */
    table.integer("due_at_ms").notNullable();
    table.string("last_error", 300).nullable();
    table.integer("created_at_ms").notNullable();
    table.integer("done_at_ms").nullable();
    table.index(["status", "due_at_ms"], "outgoing_messages_idx_due");
    table.index(["broadcast_id"], "outgoing_messages_idx_broadcast");
    table.index(["tenant_id"], "outgoing_messages_idx_tenant");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("outgoing_messages");
}
