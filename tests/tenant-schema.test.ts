import { describe, expect, it } from "vitest";
import db from "@/db/knex";
import { ensureAuthSchema, registerWorkspaceAccount } from "@/lib/auth";
import { ensureSecuritySchema } from "@/lib/security";
import { ensureSuperAdminSchema } from "@/lib/super-admin";
import {
  DEFAULT_TENANT_ID,
  ensureMultiTenantSchema,
  normalizeSlug,
  normalizeTenantAccessMode,
  rebuildTenantScopedViews,
} from "@/lib/tenant";
import {
  applyMultiTenantSchema,
  hasLegacySettingsChannelCheck,
} from "@/lib/tenant-schema";
import { up as migrateMemberSaleAlertsUp } from "../migrations/20261126000000_member_sale_alerts";

describe("Tenant Schema & Initialization", () => {
  it("normalizes slugs and tenant access modes safely", () => {
    expect(normalizeSlug("  Acme Pharmacy Ltd! ")).toBe("acme-pharmacy-ltd");
    expect(normalizeSlug("___")).toMatch(/^store-[a-z0-9]+$/);

    expect(normalizeTenantAccessMode(undefined)).toBe("both");
    expect(normalizeTenantAccessMode(null)).toBe("both");
    expect(normalizeTenantAccessMode("invalid-mode")).toBe("both");
    expect(normalizeTenantAccessMode("mobile_only")).toBe("mobile_only");
    expect(normalizeTenantAccessMode("web_only")).toBe("web_only");
    expect(normalizeTenantAccessMode("both")).toBe("both");
  });

  it("initializes base, multi-tenant, security, and super-admin schemas with v_product_catalog and member sale alert columns intact", async () => {
    await ensureAuthSchema();
    await ensureMultiTenantSchema();
    await ensureSecuritySchema();
    await ensureSuperAdminSchema();
    await rebuildTenantScopedViews(db);

    const hasAccessModeCol = await db.schema.hasColumn("tenants", "access_mode");
    expect(hasAccessModeCol).toBe(true);

    const hasLowStockCol = await db.schema.hasColumn(
      "products",
      "low_stock_threshold",
    );
    expect(hasLowStockCol).toBe(true);

    const hasAlertEnabledCol = await db.schema.hasColumn(
      "settings",
      "member_sale_alert_enabled",
    );
    const hasAlertChannelsCol = await db.schema.hasColumn(
      "settings",
      "member_sale_alert_channels",
    );
    expect(hasAlertEnabledCol).toBe(true);
    expect(hasAlertChannelsCol).toBe(true);

    const defaultTenant = await db("tenants")
      .where("id", DEFAULT_TENANT_ID)
      .first("id", "slug", "status", "access_mode");
    expect(defaultTenant).toBeTruthy();
    expect(defaultTenant?.status).toBe("active");
    expect(normalizeTenantAccessMode(defaultTenant?.access_mode)).toBe("both");

    // Verify v_product_catalog executes cleanly with low_stock_threshold column
    const catalogRows = await db("v_product_catalog")
      .where("tenant_id", DEFAULT_TENANT_ID)
      .select(
        "product_id",
        "product_name",
        "low_stock_threshold",
        "stock_quantity",
      );
    expect(Array.isArray(catalogRows)).toBe(true);
  });

  it("upgrades settings missing member_sale_alert columns via both Knex migration and applyMultiTenantSchema fast-path bypass", async () => {
    await ensureAuthSchema();
    await ensureMultiTenantSchema();

    // Simulate an existing DB that already had paper_size before member_sale_alert columns existed
    await db.schema.alterTable("settings", (table) => {
      table.dropColumn("member_sale_alert_enabled");
      table.dropColumn("member_sale_alert_channels");
    });

    expect(
      await db.schema.hasColumn("settings", "member_sale_alert_enabled"),
    ).toBe(false);
    expect(
      await db.schema.hasColumn("settings", "member_sale_alert_channels"),
    ).toBe(false);

    // applyMultiTenantSchema must not early-return when member_sale_alert columns are missing
    await applyMultiTenantSchema(db);

    expect(
      await db.schema.hasColumn("settings", "member_sale_alert_enabled"),
    ).toBe(true);
    expect(
      await db.schema.hasColumn("settings", "member_sale_alert_channels"),
    ).toBe(true);

    // Also verify the Knex migration up() independently adds them and is idempotent
    await db.schema.alterTable("settings", (table) => {
      table.dropColumn("member_sale_alert_enabled");
      table.dropColumn("member_sale_alert_channels");
    });

    await migrateMemberSaleAlertsUp(db);
    await migrateMemberSaleAlertsUp(db);

    expect(
      await db.schema.hasColumn("settings", "member_sale_alert_enabled"),
    ).toBe(true);
    expect(
      await db.schema.hasColumn("settings", "member_sale_alert_channels"),
    ).toBe(true);
  });

  it("rebuilds legacy settings carrying eod_channels IN CHECK constraint so new tenant creation succeeds", async () => {
    await ensureAuthSchema();
    await ensureMultiTenantSchema();

    const adminRow = await db("users")
      .where("tenant_id", DEFAULT_TENANT_ID)
      .first("id");
    expect(adminRow?.id).toBeTruthy();

    const existingSettings = await db("settings").select("*");

    await db.raw("PRAGMA foreign_keys = OFF");
    try {
      await db.raw("DROP TABLE IF EXISTS settings");
      await db.raw(`
        CREATE TABLE settings (
          id varchar(36) primary key,
          tenant_id varchar(64) not null default 'default-tenant',
          user_id varchar(36) not null,
          logo text default '',
          business_name varchar(255) default null,
          business_address text default null,
          business_phone varchar(50) default null,
          business_email varchar(255) default null,
          currency varchar(10) default 'GHS',
          tax_rate float default 0,
          language varchar(10) default 'en',
          business_opening_time varchar(255) default '08:00',
          business_closing_time varchar(255) default '18:00',
          business_hours_schedule text default '[]',
          business_hours_notes text default '',
          business_24_7 boolean default 0,
          eod_report_enabled boolean default 1,
          eod_business_closing_time varchar(255) default '18:00',
          eod_channels text CHECK (eod_channels IN ('in_app', 'email', 'sms')) default 'in_app',
          eod_admin_email varchar(255),
          eod_admin_phone varchar(255),
          theme varchar(20) default 'system',
          accent_color varchar(20) default 'blue',
          notification_email integer default 1,
          notification_push integer default 1,
          notification_sms integer default 0,
          member_sale_alert_enabled boolean default 0,
          member_sale_alert_channels text default '["in_app"]',
          stock_audio_alert boolean default 1,
          stock_audio_volume float default 0.5,
          stock_audio_tone varchar(255) default 'chime',
          stock_alert_threshold integer default 5,
          printer_device_name varchar(255) default '',
          print_after_sale integer default 0,
          paper_size varchar(20) default 'thermal_80mm',
          created_at datetime,
          updated_at datetime
        )
      `);
      await db.raw(
        `CREATE UNIQUE INDEX IF NOT EXISTS settings_user_id ON settings(user_id)`,
      );
      await db("settings").insert({
        id: "legacy-settings-row-1",
        tenant_id: DEFAULT_TENANT_ID,
        user_id: String(adminRow.id),
        business_name: "Legacy Store",
        eod_channels: "in_app",
        member_sale_alert_channels: '["in_app"]',
      });
    } finally {
      await db.raw("PRAGMA foreign_keys = ON");
    }

    const beforeRow = await db("sqlite_master")
      .where({ type: "table", name: "settings" })
      .first("sql");
    expect(hasLegacySettingsChannelCheck(String(beforeRow?.sql || ""))).toBe(
      true,
    );

    // Even with a warm fast-path state, applyMultiTenantSchema must rebuild settings
    await applyMultiTenantSchema(db);

    const afterRow = await db("sqlite_master")
      .where({ type: "table", name: "settings" })
      .first("sql");
    expect(hasLegacySettingsChannelCheck(String(afterRow?.sql || ""))).toBe(
      false,
    );

    const migratedRow = await db("settings")
      .where("id", "legacy-settings-row-1")
      .first("eod_channels", "business_name");
    expect(migratedRow?.business_name).toBe("Legacy Store");
    expect(migratedRow?.eod_channels).toBe('["in_app"]');

    // Creating a new workspace/tenant must now insert ['in_app'] cleanly
    const created = await registerWorkspaceAccount({
      storeName: "Nana",
      username: `nana_${Date.now()}`,
      email: `nana_${Date.now()}@gmail.com`,
      password: "Password123!",
      businessAddress: "Plot 15,Block D ,Kronum-Kwaprah",
      phonenumber: "0546296920",
    });
    expect(created.tenant.name).toBe("Nana");

    // Clean up test tenant & restore original settings rows cleanly
    await db("settings").where("tenant_id", created.tenant.id).del();
    await db("users").where("tenant_id", created.tenant.id).del();
    await db("tenants").where("id", created.tenant.id).del();
    if (existingSettings.length > 0) {
      await db("settings").del();
      await db("settings").insert(existingSettings);
    }
  });
});

