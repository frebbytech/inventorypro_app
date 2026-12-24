/**
 * Fill a new local database with two years of made-up sales.
 *
 *   npx tsx scripts/load-test/seed.ts <new file> [shops] [sales per shop per day]
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import bcrypt from "bcryptjs";
import knex from "knex";

const DAYS = 730;
const PRODUCTS = 1000;
const CUSTOMERS = 2000;
const CASHIERS = 5;
const HOUR_MS = 60 * 60 * 1000;

const LOAD_TEST_PASSWORD = "load-test-only-1";

const [target, shopCount = "10", salesPerDay = "100"] = process.argv.slice(2);
if (!target || existsSync(target)) {
  throw new Error("Give the path of a database file that does not exist yet.");
}

/** The same data in every run, so that two measurements can be compared. */
let state = 20261223;
function random(max: number): number {
  state = (state * 1103515245 + 12345) % 2147483648;
  return Math.floor((state / 2147483648) * max);
}

async function main(): Promise<void> {
  process.env.DATABASE_URL = path.resolve(target);
  const { default: config } = await import("../../knexfile");
  const { runMigrations } = await import("../../src/db/migrate");
  const db = knex(config);
  await runMigrations(db);
  await db.destroy();

  const sqlite = new DatabaseSync(target);
  sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA foreign_keys = OFF;");

  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  function insert(table: string, row: Record<string, string | number | null>): void {
    const columns = Object.keys(row);
    const key = `${table}:${columns.join()}`;
    let statement = statements.get(key);
    if (!statement) {
      statement = sqlite.prepare(
        `INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map(() => "?").join()})`,
      );
      statements.set(key, statement);
    }
    statement.run(...Object.values(row));
  }

  const passwordHash = bcrypt.hashSync(LOAD_TEST_PASSWORD, 4);
  const start = Date.now() - DAYS * 24 * HOUR_MS;

  for (let shop = 1; shop <= Number(shopCount); shop += 1) {
    sqlite.exec("BEGIN");
    const tenant_id = `shop-${shop}`;
    const created_at = new Date(start).toISOString();
    const users = Array.from({ length: CASHIERS + 1 }, (_, i) => `u-${shop}-${i}`);
    insert("tenants", { id: tenant_id, name: `Shop ${shop}`, slug: tenant_id, owner_user_id: users[0], created_at });
    users.forEach((id, i) =>
      insert("users", {
        id, tenant_id, created_at,
        username: i === 0 ? `owner${shop}` : `cashier${shop}-${i}`,
        email: `${id}@example.com`,
        password_hash: passwordHash,
        firstname: "Test",
        lastname: `User ${i}`,
        role: i === 0 ? "admin" : "member",
      }),
    );
    insert("settings", { id: `set-${shop}`, tenant_id, user_id: users[0], business_name: `Shop ${shop}` });
    insert("suppliers", { id: `s-${shop}`, tenant_id, user_id: users[0], name: "Main supplier", created_at });
    for (let c = 0; c < 20; c += 1) {
      insert("product_categories", { id: `c-${shop}-${c}`, tenant_id, user_id: users[0], name: `Category ${c}`, created_at });
    }
    const prices: number[] = [];
    for (let p = 0; p < PRODUCTS; p += 1) {
      prices.push(1 + random(20000) / 100);
      insert("products", {
        id: `p-${shop}-${p}`, tenant_id, user_id: users[0], category_id: `c-${shop}-${p % 20}`,
        name: `Product ${p}`, barcode: `600${shop}${String(p).padStart(6, "0")}`,
        cost_price: Math.round(prices[p] * 70) / 100, unit_price: prices[p],
        stock_quantity: 1000 + random(1000), created_at,
      });
      insert("inventory", {
        id: `i-${shop}-${p}`, tenant_id, user_id: users[0], supplier_id: `s-${shop}`, product_id: `p-${shop}-${p}`,
        product_category_id: `c-${shop}-${p % 20}`, quantity: 100, restock_date: created_at, created_at,
      });
    }
    for (let c = 0; c < CUSTOMERS; c += 1) {
      insert("customers", {
        id: `cu-${shop}-${c}`, tenant_id, user_id: users[0], name: `Customer ${c}`,
        phonenumber: `024${String(c).padStart(7, "0")}`, created_at,
      });
    }

    const total = DAYS * Number(salesPerDay);
    for (let n = 0; n < total; n += 1) {
      const day = Math.floor(n / Number(salesPerDay));
      const date = new Date(start + day * 24 * HOUR_MS + random(24 * HOUR_MS)).toISOString();
      const id = randomUUID();
      const user_id = users[random(users.length)];
      const items = Array.from({ length: 1 + random(4) }, () => ({
        product: random(PRODUCTS),
        quantity: 1 + random(3),
      }));
      const amount = items.reduce((sum, item) => sum + item.quantity * prices[item.product], 0);
      insert("sales", {
        id, tenant_id, user_id, date,
        customer_id: `cu-${shop}-${random(CUSTOMERS)}`,
        receipt_number: `R-${shop}-${n}`,
        total_amount: Math.round(amount * 100) / 100,
        payment_mode: random(3) === 0 ? "momo" : "cash",
        status: "completed", created_at: date, updated_at: date,
      });
      items.forEach((item, i) =>
        insert("sale_items", {
          id: `${id}-${i}`, tenant_id, sales_id: id, product_id: `p-${shop}-${item.product}`,
          quantity: item.quantity, unit_price: prices[item.product], created_at: date,
        }),
      );
      insert("audit_logs", {
        id: `a-${id}`, tenant_id, user_id, entity_type: "sale", entity_id: id, action: "create",
        new_values: "{}", created_at: date,
      });
      insert("activity_logs", {
        id: `l-${id}`, tenant_id, user_id, activity_type: "sale_created", title: "Sale", created_at: date,
      });
      insert("notifications", {
        id: `n-${id}`, tenant_id, user_id: users[0], type: "sale", title: "Sale", message: "Sale", created_at: date,
      });
      insert("sync_events", {
        tenant_id, entity_type: "sale", entity_id: id, action: "upsert", created_at: date,
      });
    }
    sqlite.exec("COMMIT");
    console.log(`Shop ${shop}: ${total} sales`);
  }
  sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  sqlite.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
