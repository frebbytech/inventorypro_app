import type { Knex } from "knex";

async function addMissingUserColumns(knex: Knex): Promise<void> {
  const [hasEnabled, hasMethod, hasUpdatedAt] = await Promise.all([
    knex.schema.hasColumn("users", "two_factor_enabled"),
    knex.schema.hasColumn("users", "two_factor_method"),
    knex.schema.hasColumn("users", "two_factor_updated_at"),
  ]);
  if (hasEnabled && hasMethod && hasUpdatedAt) return;

  await knex.schema.alterTable("users", (table) => {
    if (!hasEnabled) {
      table.boolean("two_factor_enabled").notNullable().defaultTo(false);
    }
    if (!hasMethod) {
      table.string("two_factor_method", 20).notNullable().defaultTo("email");
    }
    if (!hasUpdatedAt) {
      table.timestamp("two_factor_updated_at").nullable();
    }
  });
}

/** Two-factor sign-in and Super Admin tables, which the app used to create while running. */
export async function createPlatformTables(knex: Knex): Promise<void> {
  await addMissingUserColumns(knex);

  if (!(await knex.schema.hasTable("two_factor_codes"))) {
    await knex.schema.createTable("two_factor_codes", (table) => {
      table.string("id", 64).primary();
      table.string("tenant_id", 64).notNullable().defaultTo("default-tenant").index();
      table.string("user_id", 64).notNullable().index();
      table.string("code_hash", 128).notNullable();
      table.string("method", 20).notNullable().defaultTo("email");
      table.integer("attempts").notNullable().defaultTo(0);
      table.timestamp("expires_at").notNullable();
      table.timestamp("consumed_at").nullable();
      table.timestamp("created_at").defaultTo(knex.fn.now());
    });
  } else if (!(await knex.schema.hasColumn("two_factor_codes", "tenant_id"))) {
    await knex.schema.alterTable("two_factor_codes", (table) => {
      table.string("tenant_id", 64).notNullable().defaultTo("default-tenant").index();
    });
  }

  if (!(await knex.schema.hasTable("super_admins"))) {
    await knex.schema.createTable("super_admins", (table) => {
      table.string("id", 64).primary();
      table.string("username", 100).notNullable().unique();
      table.string("email", 255).notNullable().unique();
      table.string("password_hash", 255).notNullable();
      table.string("fullname", 150).notNullable().defaultTo("Platform Super Admin");
      table.timestamp("last_login_at").nullable();
      table.timestamps(true, true);
    });
  }
  if (!(await knex.schema.hasTable("platform_settings"))) {
    await knex.schema.createTable("platform_settings", (table) => {
      table.string("key", 100).primary();
      table.text("value").nullable();
      table.string("updated_by_super_admin_id", 64).nullable();
      table.timestamp("updated_at").nullable();
    });
  }
  if (!(await knex.schema.hasTable("super_admin_sessions"))) {
    await knex.schema.createTable("super_admin_sessions", (table) => {
      table.string("id", 64).primary();
      table.string("super_admin_id", 64).notNullable().index();
      table.string("token_hash", 64).notNullable().unique();
      table.timestamp("created_at").notNullable();
      table.timestamp("expires_at").notNullable();
      table.timestamp("revoked_at").nullable();
    });
  }
  if (!(await knex.schema.hasTable("super_admin_login_attempts"))) {
    await knex.schema.createTable("super_admin_login_attempts", (table) => {
      table.string("id", 64).primary();
      table.string("account", 255).notNullable();
      table.string("ip_address", 64).notNullable();
      table.integer("succeeded").notNullable().defaultTo(0);
      table.timestamp("created_at").notNullable().index();
    });
  }
}
