import type { Knex } from "knex";

/**
 * The database itself refuses to change or remove audit entries. The one exception is
 * clearing `user_id`, which happens when the employee's account is removed.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit entries cannot be deleted.');
    END`);
  await knex.raw(`
    CREATE TRIGGER audit_logs_no_update
    BEFORE UPDATE OF id, tenant_id, entity_type, entity_id, action, old_values,
      new_values, ip_address, user_agent, created_at ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit entries cannot be changed.');
    END`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TRIGGER audit_logs_no_update`);
  await knex.raw(`DROP TRIGGER audit_logs_no_delete`);
}
