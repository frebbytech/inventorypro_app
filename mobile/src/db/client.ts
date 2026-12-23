import { drizzle, type ExpoSQLiteDatabase } from "drizzle-orm/expo-sqlite";
import * as SQLite from "expo-sqlite";
import { CLEAR_STORE_DATA_SQL, retireSampleStore } from "./offlineStore";
import { getLocalDatabaseName, openLocalDatabase } from "./encryptedDatabase";
import * as schema from "./schema";

export type ExpoSqliteDrizzleDb = ExpoSQLiteDatabase<typeof schema>;

let rawSqlite: SQLite.SQLiteDatabase | null = null;
let drizzleDb: ExpoSqliteDrizzleDb | null = null;
let readyPromise: Promise<ExpoSqliteDrizzleDb> | null = null;

function getRawSqlite(): SQLite.SQLiteDatabase {
  if (!rawSqlite) {
    rawSqlite = openLocalDatabase();
  }
  return rawSqlite;
}

export function getDrizzleDb(): ExpoSqliteDrizzleDb {
  if (!drizzleDb) {
    drizzleDb = drizzle(getRawSqlite(), { schema });
  }
  return drizzleDb;
}

function ensureColumnExists(
  sqlite: SQLite.SQLiteDatabase,
  table: string,
  column: string,
  definitionSql: string,
): void {
  try {
    const cols = sqlite.getAllSync<{ name: string }>(`PRAGMA table_info(${table});`);
    if (!cols.some((c) => c.name === column)) {
      sqlite.execSync(`ALTER TABLE ${table} ADD COLUMN ${column} ${definitionSql};`);
    }
  } catch {
    // Ignore if table not created yet or column already added concurrently
  }
}

function ensureTablesSync(sqlite: SQLite.SQLiteDatabase): void {
  try {
    sqlite.execSync("PRAGMA journal_mode = WAL;");
  } catch {
    // Ignore on platforms where WAL mode is not applicable (e.g., web wa-sqlite)
  }
  try {
    sqlite.execSync("PRAGMA temp_store = MEMORY;");
    sqlite.execSync("PRAGMA busy_timeout = 5000;");
    sqlite.execSync("PRAGMA cache_size = -4000;");
  } catch {
    // Ignore pragma failures on constrained engines
  }

  sqlite.execSync(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      firstname TEXT NOT NULL DEFAULT '',
      lastname TEXT NOT NULL DEFAULT '',
      phonenumber TEXT DEFAULT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT DEFAULT NULL,
      last_login_at TEXT DEFAULT NULL,
      two_factor_enabled INTEGER NOT NULL DEFAULT 0,
      two_factor_method TEXT NOT NULL DEFAULT 'email',
      two_factor_updated_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token TEXT DEFAULT NULL,
      device_name TEXT DEFAULT NULL,
      device_type TEXT DEFAULT NULL,
      operating_system TEXT DEFAULT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_activity_at TEXT DEFAULT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS user_sessions_idx_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS user_sessions_idx_active ON user_sessions(is_active);
    CREATE INDEX IF NOT EXISTS user_sessions_idx_token ON user_sessions(token);

    CREATE TABLE IF NOT EXISTS settings (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      business_name TEXT NOT NULL DEFAULT 'Inventory Pro',
      business_address TEXT NOT NULL DEFAULT 'AK-459-6364, Kumasi',
      business_phone TEXT NOT NULL DEFAULT '+233543772591',
      business_email TEXT NOT NULL DEFAULT 'inventorypro@frebbytech.com',
      currency TEXT NOT NULL DEFAULT 'GHS',
      tax_rate REAL NOT NULL DEFAULT 0.01,
      stock_alert_threshold INTEGER NOT NULL DEFAULT 5,
      language TEXT NOT NULL DEFAULT 'en',
      notification_email INTEGER NOT NULL DEFAULT 0,
      notification_push INTEGER NOT NULL DEFAULT 0,
      notification_sms INTEGER NOT NULL DEFAULT 0,
      member_sale_alert_enabled INTEGER NOT NULL DEFAULT 0,
      member_sale_alert_channels TEXT NOT NULL DEFAULT '["in_app"]',
      stock_audio_alert INTEGER NOT NULL DEFAULT 1,
      stock_audio_tone TEXT NOT NULL DEFAULT 'chime',
      stock_audio_volume REAL NOT NULL DEFAULT 0.5,
      eod_report_enabled INTEGER NOT NULL DEFAULT 0,
      eod_business_closing_time TEXT NOT NULL DEFAULT '18:00',
      eod_admin_email TEXT NOT NULL DEFAULT '',
      eod_admin_phone TEXT NOT NULL DEFAULT '',
      business_24_7 INTEGER NOT NULL DEFAULT 0,
      business_opening_time TEXT NOT NULL DEFAULT '08:00',
      business_closing_time TEXT NOT NULL DEFAULT '18:00',
      business_hours_schedule TEXT NOT NULL DEFAULT '[]',
      business_hours_notes TEXT NOT NULL DEFAULT '',
      print_after_sale INTEGER NOT NULL DEFAULT 1,
      paper_size TEXT NOT NULL DEFAULT 'thermal_80mm',
      members_can_refund INTEGER NOT NULL DEFAULT 0,
      members_can_adjust_stock INTEGER NOT NULL DEFAULT 0,
      member_discount_limit_percent INTEGER NOT NULL DEFAULT 10,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS product_categories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, name),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      name TEXT NOT NULL,
      photo_url TEXT DEFAULT '',
      barcode TEXT DEFAULT '',
      description TEXT DEFAULT '',
      cost_price REAL NOT NULL CHECK (cost_price >= 0),
      unit_price REAL NOT NULL CHECK (unit_price >= 0),
      stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
      low_stock_threshold INTEGER NOT NULL DEFAULT 5,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (category_id) REFERENCES product_categories(id)
    );

    CREATE INDEX IF NOT EXISTS products_idx_name ON products(name);
    CREATE INDEX IF NOT EXISTS products_idx_barcode ON products(barcode);
    CREATE INDEX IF NOT EXISTS products_idx_category ON products(category_id);

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT DEFAULT NULL,
      address TEXT DEFAULT NULL,
      phonenumber TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      receipt_number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL DEFAULT (datetime('now')),
      details TEXT DEFAULT '',
      total_amount REAL NOT NULL CHECK (total_amount >= 0),
      discount_amount REAL NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
      tax_amount REAL NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
      amount_paid REAL NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
      payment_mode TEXT NOT NULL DEFAULT 'cash' CHECK (payment_mode IN ('cash', 'momo', 'bank', 'cheque')),
      status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed', 'refunded')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );

    CREATE INDEX IF NOT EXISTS sales_idx_date ON sales(date);
    CREATE INDEX IF NOT EXISTS sales_idx_status ON sales(status);
    CREATE INDEX IF NOT EXISTS sales_idx_receipt ON sales(receipt_number);

    CREATE TABLE IF NOT EXISTS sale_items (
      id TEXT PRIMARY KEY,
      sales_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity >= 0),
      unit_price REAL NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (sales_id) REFERENCES sales(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id)
    );

    CREATE INDEX IF NOT EXISTS sale_items_idx_sales ON sale_items(sales_id);
    CREATE INDEX IF NOT EXISTS sale_items_idx_product ON sale_items(product_id);

    CREATE TABLE IF NOT EXISTS inventory (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      product_category_id TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      restock_date TEXT NOT NULL,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (product_category_id) REFERENCES product_categories(id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT DEFAULT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'approve', 'cancel', 'login', 'logout')),
      old_values TEXT DEFAULT NULL,
      new_values TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      company_name TEXT NOT NULL DEFAULT '',
      email TEXT DEFAULT NULL,
      address TEXT DEFAULT NULL,
      phonenumber TEXT DEFAULT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS suppliers_idx_name ON suppliers(name);
    CREATE INDEX IF NOT EXISTS suppliers_idx_company ON suppliers(company_name);

    CREATE TABLE IF NOT EXISTS supplier_transactions (
      id TEXT PRIMARY KEY,
      transaction_no TEXT NOT NULL UNIQUE,
      supplier_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      delivered_by TEXT DEFAULT NULL,
      transaction_date TEXT NOT NULL DEFAULT (datetime('now')),
      total_amount REAL NOT NULL CHECK (total_amount >= 0),
      amount_paid REAL NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
      balance REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'cash' CHECK (payment_mode IN ('cash', 'momo', 'bank', 'cheque')),
      status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'pending', 'cancelled')),
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS supplier_tx_idx_supplier ON supplier_transactions(supplier_id);
    CREATE INDEX IF NOT EXISTS supplier_tx_idx_date ON supplier_transactions(transaction_date);

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT DEFAULT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      reference_type TEXT DEFAULT NULL,
      reference_id TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS notifications_idx_user_read ON notifications(user_id, is_read);
    CREATE INDEX IF NOT EXISTS notifications_idx_created ON notifications(created_at);

    CREATE TABLE IF NOT EXISTS broadcast_messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      recipient_group TEXT NOT NULL CHECK (recipient_group IN ('employees', 'customers', 'suppliers')),
      channel TEXT NOT NULL CHECK (channel IN ('in_app', 'sms', 'email')),
      subject TEXT DEFAULT NULL,
      content TEXT NOT NULL,
      recipient_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'queued', 'partial', 'failed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (sender_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS broadcast_messages_idx_created ON broadcast_messages(created_at);

    CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sync_outbox (
      id TEXT PRIMARY KEY,
      client_mutation_id TEXT NOT NULL UNIQUE,
      entity_type TEXT NOT NULL,
      operation TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT 'POST',
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'conflict', 'failed')),
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT DEFAULT NULL,
      tenant_id TEXT DEFAULT NULL,
      user_id TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS sync_outbox_idx_status_created ON sync_outbox(status, created_at);
  `);

  // Idempotent schema migrations for pre-existing local SQLite databases
  ensureColumnExists(sqlite, "users", "two_factor_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "users", "two_factor_method", "TEXT NOT NULL DEFAULT 'email'");
  ensureColumnExists(sqlite, "users", "two_factor_updated_at", "TEXT DEFAULT NULL");

  ensureColumnExists(sqlite, "sync_outbox", "tenant_id", "TEXT DEFAULT NULL");
  ensureColumnExists(sqlite, "sync_outbox", "user_id", "TEXT DEFAULT NULL");
  sqlite.execSync(`
    UPDATE sync_outbox
    SET tenant_id = (SELECT value FROM sync_meta WHERE key = 'tenant_id')
    WHERE tenant_id IS NULL;
  `);

  ensureColumnExists(sqlite, "settings", "language", "TEXT NOT NULL DEFAULT 'en'");
  ensureColumnExists(sqlite, "settings", "notification_email", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "notification_push", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "notification_sms", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "member_sale_alert_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "member_sale_alert_channels", "TEXT NOT NULL DEFAULT '[\"in_app\"]'");
  ensureColumnExists(sqlite, "settings", "stock_audio_alert", "INTEGER NOT NULL DEFAULT 1");
  ensureColumnExists(sqlite, "settings", "stock_audio_tone", "TEXT NOT NULL DEFAULT 'chime'");
  ensureColumnExists(sqlite, "settings", "stock_audio_volume", "REAL NOT NULL DEFAULT 0.5");
  ensureColumnExists(sqlite, "settings", "eod_report_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "eod_business_closing_time", "TEXT NOT NULL DEFAULT '18:00'");
  ensureColumnExists(sqlite, "settings", "eod_admin_email", "TEXT NOT NULL DEFAULT ''");
  ensureColumnExists(sqlite, "settings", "eod_admin_phone", "TEXT NOT NULL DEFAULT ''");
  ensureColumnExists(sqlite, "settings", "business_24_7", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "business_opening_time", "TEXT NOT NULL DEFAULT '08:00'");
  ensureColumnExists(sqlite, "settings", "business_closing_time", "TEXT NOT NULL DEFAULT '18:00'");
  ensureColumnExists(sqlite, "settings", "business_hours_schedule", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumnExists(sqlite, "settings", "business_hours_notes", "TEXT NOT NULL DEFAULT ''");
  ensureColumnExists(sqlite, "settings", "print_after_sale", "INTEGER NOT NULL DEFAULT 1");
  ensureColumnExists(sqlite, "settings", "paper_size", "TEXT NOT NULL DEFAULT 'thermal_80mm'");
  ensureColumnExists(sqlite, "settings", "members_can_refund", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "members_can_adjust_stock", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(sqlite, "settings", "member_discount_limit_percent", "INTEGER NOT NULL DEFAULT 10");
}

export function isSqliteFullError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : String(err ?? "");
  const lower = msg.toLowerCase();
  return (
    lower.includes("sqlite_full") ||
    lower.includes("database or disk is full") ||
    lower.includes("disk full") ||
    lower.includes("quotaexceedederror") ||
    lower.includes("no space left") ||
    lower.includes("error code 13")
  );
}

export function reclaimSqliteSpace(): void {
  try {
    const sqlite = getRawSqlite();
    sqlite.execSync("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // Ignore on platforms that don't support WAL checkpoint (e.g. web wa-sqlite)
  }
}

const CLEAR_CLOUD_CACHE_SQL = `
  PRAGMA foreign_keys = OFF;
  ${CLEAR_STORE_DATA_SQL}
  PRAGMA foreign_keys = ON;
`;

/**
 * Empty the copy of the cloud data so that it can be downloaded again. Changes
 * waiting to be uploaded exist only on this phone, so the file is never deleted
 * while there are any.
 */
export async function resetDatabaseForCloudSync(): Promise<ExpoSqliteDrizzleDb> {
  const waiting = getRawSqlite().getFirstSync<{ total: number }>(
    "SELECT COUNT(*) AS total FROM sync_outbox;",
  );
  if ((waiting?.total ?? 0) > 0) {
    try {
      getRawSqlite().execSync(CLEAR_CLOUD_CACHE_SQL);
    } catch {
      throw new Error(
        "This phone's storage is full. Free up some space and try again. Your waiting changes are still saved on this phone.",
      );
    }
    return getDrizzleDb();
  }

  readyPromise = null;
  if (rawSqlite) {
    try {
      rawSqlite.execSync("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // ignore
    }
    try {
      await rawSqlite.closeAsync();
    } catch {
      try {
        rawSqlite.closeSync();
      } catch {
        // ignore
      }
    }
    rawSqlite = null;
    drizzleDb = null;
  }

  try {
    await SQLite.deleteDatabaseAsync(getLocalDatabaseName());
  } catch {
    // Fallback if file deletion is blocked (e.g. web engine): clear tables in place
    try {
      getRawSqlite().execSync(`${CLEAR_CLOUD_CACHE_SQL} VACUUM;`);
    } catch {
      // ignore
    }
  }

  const sqlite = getRawSqlite();
  ensureTablesSync(sqlite);
  const db = getDrizzleDb();
  readyPromise = Promise.resolve(db);
  return db;
}

export async function ensureDbReady(): Promise<ExpoSqliteDrizzleDb> {
  if (!readyPromise) {
    readyPromise = (async () => {
      const sqlite = getRawSqlite();
      ensureTablesSync(sqlite);
      const db = getDrizzleDb();
      retireSampleStore(db);
      return db;
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}
