import type { Knex } from "knex";
import * as memberSaleAlerts from "./20261126000000_member_sale_alerts";
import * as moneyInPesewas from "./20261223110000_money_in_pesewas";
import * as refunds from "./20261223120000_refunds";
import * as reportingViews from "./20261223130000_reporting_views";
import * as storePermissions from "./20261223140000_store_permissions";
import * as appendOnlyAuditLog from "./20261223150000_append_only_audit_log";
import * as authAttempts from "./20261223160000_auth_attempts";
import * as reportsAtScale from "./20261224100000_reports_at_scale";
import * as outgoingMessages from "./20261224110000_outgoing_messages";
import * as errorReports from "./20261224120000_error_reports";
import { createBaseTables } from "./legacy/base-schema";
import { createPlatformTables } from "./legacy/platform-schema";
import { applyMultiTenantSchema } from "./legacy/tenant-schema";

interface NamedMigration extends Knex.Migration {
  /** Written to `knex_migrations`, so never rename one that has been released. */
  name: string;
  config?: { transaction: boolean };
}

/**
 * The tables as they were before migrations were used for every change. Existing
 * databases already have them, so each step only adds what is missing, and none can
 * be undone: going back further means restoring a backup.
 */
function baseline(name: string, up: (knex: Knex) => Promise<void>): NamedMigration {
  return {
    name,
    up,
    down: async () => {
      throw new Error(`${name} cannot be rolled back. Restore a backup instead.`);
    },
    // These steps rebuild tables with foreign keys off, which a transaction ignores.
    config: { transaction: false },
  };
}

/** Oldest first. Add new migrations at the end, with a `down` that a test runs. */
export const migrations: NamedMigration[] = [
  baseline("20260823161520_inventory_pro_dev_tables.ts", createBaseTables),
  baseline("20261117000000_multi_tenant_and_sync.ts", applyMultiTenantSchema),
  baseline("20261126000000_member_sale_alerts.ts", memberSaleAlerts.up),
  baseline("20261223100000_platform_tables.ts", createPlatformTables),
  { name: "20261223110000_money_in_pesewas", ...moneyInPesewas },
  { name: "20261223120000_refunds", ...refunds },
  { name: "20261223130000_reporting_views", ...reportingViews },
  { name: "20261223140000_store_permissions", ...storePermissions },
  { name: "20261223150000_append_only_audit_log", ...appendOnlyAuditLog },
  { name: "20261223160000_auth_attempts", ...authAttempts },
  { name: "20261224100000_reports_at_scale", ...reportsAtScale },
  { name: "20261224110000_outgoing_messages", ...outgoingMessages },
  { name: "20261224120000_error_reports", ...errorReports },
];

/** Built into the server, so the desktop app needs no separate migration files. */
export const migrationSource: Knex.MigrationSource<NamedMigration> = {
  getMigrations: async () => migrations,
  getMigrationName: (migration) => migration.name,
  getMigration: async (migration) => migration,
};
