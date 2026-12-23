import { createHash } from "node:crypto";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Loaded by path because the root type check resolves "@/" to the web app.
const load = (file: string) =>
  import(path.resolve(import.meta.dirname, "../../mobile/src", file));

const PLAIN = "inventory_pro.db";
const RECORD = "inventory_pro_database";
const owner = {
  storeName: "Ama's Shop",
  fullName: "Ama Mensah",
  username: "ama",
  password: "a long password",
};

let files: typeof import("../mocks/expo-sqlite");
let keychain: typeof import("../mocks/expo-secure-store");

beforeEach(async () => {
  vi.doUnmock("expo-sqlite");
  vi.doUnmock("expo-secure-store");
  vi.resetModules();
  files = await import("../mocks/expo-sqlite");
  keychain = await import("../mocks/expo-secure-store");
});

/** Start the app again on the same phone: new code, same files and keychain. */
async function restart() {
  vi.resetModules();
  vi.doMock("expo-sqlite", () => files);
  vi.doMock("expo-secure-store", () => keychain);
  const client = await load("db/client.ts");
  const names = await load("db/encryptedDatabase.ts");
  const db = await client.ensureDbReady();
  return { db, client, name: names.getLocalDatabaseName() as string };
}

const SALE_WAITING = `
  INSERT INTO sync_outbox (id, client_mutation_id, entity_type, operation, endpoint, method, payload_json)
  VALUES ('1', 'm1', 'sale', 'create', '/x', 'POST', '{}')`;
const waiting = (db: { $client: { getFirstSync: (sql: string) => unknown } }) =>
  (db.$client.getFirstSync("SELECT COUNT(*) AS n FROM sync_outbox") as { n: number }).n;

/** A phone that used a version without encryption and has a sale to send. */
async function oldPhone() {
  const { db } = await restart();
  db.$client.execSync(SALE_WAITING);
  db.$client.closeSync();
  files.cipher.enabled = true;
}

describe("the encrypted phone database", () => {
  it("moves an old database over once, with the sales that wait to be sent", async () => {
    await oldPhone();
    const first = await restart();
    expect(first.name).not.toBe(PLAIN);
    expect(waiting(first.db)).toBe(1);
    expect(files.databaseExists(PLAIN)).toBe(false);
    expect(() =>
      files.openDatabaseSync(first.name).getAllSync("SELECT * FROM sync_outbox"),
    ).toThrow(/not a database/);

    const second = await restart();
    expect(second.name).toBe(first.name);
    expect(waiting(second.db)).toBe(1);
  });

  it("keeps the old database when the copy fails, and tries again", async () => {
    await oldPhone();
    vi.spyOn(console, "error").mockImplementation(() => {});
    files.cipher.failExport = true;
    const full = await restart();
    expect(full.name).toBe(PLAIN);
    expect(waiting(full.db)).toBe(1);
    expect(keychain.getItem(RECORD)).toBeNull();
    full.db.$client.closeSync();

    files.cipher.failExport = false;
    const retried = await restart();
    expect(retried.name).not.toBe(PLAIN);
    expect(waiting(retried.db)).toBe(1);
  });

  it("never overwrites a database whose key was lost", async () => {
    files.cipher.enabled = true;
    const before = await restart();
    await keychain.deleteItemAsync(RECORD);
    const after = await restart();
    expect(after.name).not.toBe(before.name);
    expect(files.databaseExists(before.name)).toBe(true);
  });

  it("stays encrypted after the store data is reset", async () => {
    files.cipher.enabled = true;
    const { client, db, name } = await restart();
    db.$client.execSync("INSERT INTO sync_meta (key, value) VALUES ('old', 'store')");
    db.$client.closeSync();
    const emptied = await client.resetDatabaseForCloudSync();
    expect(emptied.$client.getAllSync("SELECT * FROM sync_meta")).toEqual([]);
    expect(files.cipher.keys.has(name)).toBe(true);
  });
});

describe("passwords on the phone", () => {
  it("accepts a password stored the old way and then stores it with scrypt", async () => {
    const { db } = await restart();
    const offline = await load("db/offlineStore.ts");
    const queries = await load("db/queries.ts");
    await offline.createOfflineStore(db, owner);

    const salt = "00112233445566778899aabbccddeeff";
    let digest = `${salt}:${owner.password}`;
    for (let i = 0; i < 64; i += 1) {
      digest = createHash("sha256").update(`${digest}:${salt}`).digest("hex");
    }
    db.$client.execSync(`UPDATE users SET password_hash = 'sha256$${salt}$${digest}'`);

    const signIn = () =>
      queries.authenticateWithCredentials(db, {
        identifier: owner.username,
        password: owner.password,
      });
    await signIn();
    const row = db.$client.getFirstSync("SELECT password_hash AS hash FROM users") as {
      hash: string;
    };
    expect(row.hash).toMatch(/^scrypt\$/);
    await signIn();
    await expect(
      queries.authenticateWithCredentials(db, {
        identifier: owner.username,
        password: "wrong password",
      }),
    ).rejects.toThrow();
  });
});

describe("what cashiers can do on the phone", () => {
  it("follows the store's settings, also without a connection", async () => {
    const { db } = await restart();
    const offline = await load("db/offlineStore.ts");
    const queries = await load("db/queries.ts");
    await offline.createOfflineStore(db, owner);
    db.$client.execSync(`
      INSERT INTO users (id, username, email, password_hash, role)
        VALUES ('kofi', 'kofi', 'kofi@example.com', 'x', 'member');
      INSERT INTO product_categories (id, user_id, name) VALUES ('c', 'kofi', 'Food');
      INSERT INTO products (id, user_id, category_id, name, cost_price, unit_price, stock_quantity)
        VALUES ('rice', 'kofi', 'c', 'Rice', 60, 100, 50);
    `);
    const sell = (discountAmount: number, userId = "kofi") =>
      queries.createSale(db, {
        userId,
        items: [{ productId: "rice", quantity: 1 }],
        discountAmount,
        paymentMethod: "cash",
      });
    const restock = () => queries.recordRestock(db, { userId: "kofi", productId: "rice", quantity: 5 });

    const sale = sell(10);
    expect(() => sell(10.01)).toThrow(/up to 10% discount/);
    expect(restock).toThrow(/Ask an admin/);
    expect(() =>
      queries.refundSale(db, { saleId: sale.id, userId: "kofi", reason: "Damaged" }),
    ).toThrow(/Ask an admin/);

    db.$client.execSync(
      "UPDATE settings SET members_can_refund = 1, members_can_adjust_stock = 1, member_discount_limit_percent = 50",
    );
    sell(50);
    restock();
    queries.refundSale(db, { saleId: sale.id, userId: "kofi", reason: "Damaged" });
  });
});
