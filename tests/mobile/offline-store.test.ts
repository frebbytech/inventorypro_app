import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Loaded by path because the root type check resolves "@/" to the web app.
const load = (file: string) =>
  import(path.resolve(import.meta.dirname, "../../mobile/src", file));

const DATABASE = "inventory_pro.db";
const owner = {
  storeName: "Ama's Shop",
  fullName: "Ama Mensah",
  username: "Ama",
  password: "a long password",
};

/** A phone with nothing on it, as after installing the app. */
async function freshPhone() {
  vi.resetModules();
  const { deleteDatabaseAsync, openDatabaseSync } = await import("../mocks/expo-sqlite");
  await deleteDatabaseAsync(DATABASE);
  return {
    sqlite: openDatabaseSync(DATABASE),
    client: await load("db/client.ts"),
    offline: await load("db/offlineStore.ts"),
    queries: await load("db/queries.ts"),
  };
}

const count = (sqlite: { getFirstSync: (sql: string) => unknown }, table: string) =>
  (sqlite.getFirstSync(`SELECT COUNT(*) AS n FROM ${table}`) as { n: number }).n;

describe("offline mode on a new phone", () => {
  it("starts empty and lets only the first person create the store", async () => {
    const { client, offline, queries, sqlite } = await freshPhone();
    const db = await client.ensureDbReady();
    expect(count(sqlite, "users") + count(sqlite, "products")).toBe(0);
    expect(offline.needsOfflineSetup(db)).toBe(true);

    await expect(
      offline.createOfflineStore(db, { ...owner, password: "short" }),
    ).rejects.toThrow(/10 characters/);
    await offline.createOfflineStore(db, owner);
    const session = await queries.authenticateWithCredentials(db, {
      identifier: "ama",
      password: owner.password,
    });
    expect(session.user).toMatchObject({ role: "admin", firstname: "Ama" });
    expect(session.store).toMatchObject({ storeName: "Ama's Shop", storePhone: "" });

    expect(offline.needsOfflineSetup(db)).toBe(false);
    await expect(
      offline.createOfflineStore(db, { ...owner, username: "thief" }),
    ).rejects.toThrow(/already has/);
  });

  it("replaces the copy of a cloud store but keeps changes waiting to be sent", async () => {
    const { client, offline, sqlite } = await freshPhone();
    const db = await client.ensureDbReady();
    sqlite.execSync(`
      INSERT INTO users (id, username, email, password_hash, role)
      VALUES ('u1', 'kofi', 'kofi@example.com', '${offline.CLOUD_ACCOUNT_PASSWORD}', 'admin');
      INSERT INTO customers (id, user_id, name) VALUES ('c1', 'u1', 'Private Customer');
      INSERT INTO sync_outbox (id, client_mutation_id, entity_type, operation, endpoint, method, payload_json)
      VALUES ('1', 'm1', 'sale', 'create', '/x', 'POST', '{}');
    `);
    await offline.createOfflineStore(db, owner);
    expect(count(sqlite, "customers")).toBe(0);
    expect(count(sqlite, "sync_outbox")).toBe(1);
  });
});

describe("a phone that still has the sample store", () => {
  const withSampleStore = async (extraSql = "") => {
    const phone = await freshPhone();
    await phone.client.ensureDbReady();
    const { hashPassword } = await load("db/crypto.ts");
    const shared = await hashPassword("shared-password");
    phone.sqlite.execSync(`
      INSERT INTO users (id, username, email, password_hash, role, last_login_at) VALUES
        ('user-admin-001', 'sample', 'sample@example.com', '${shared}', 'admin', '2026-12-01'),
        ('user-staff-002', 'staff', 'staff@example.com', '${shared}', 'member', NULL);
      INSERT INTO settings (id, user_id) VALUES ('settings-001', 'user-admin-001');
      INSERT INTO customers (id, user_id, name) VALUES ('cust-walkin', 'user-admin-001', 'Walk-in Customer');
      INSERT INTO sales (id, customer_id, user_id, receipt_number, total_amount, payment_mode)
      VALUES ('sale-1042', 'cust-walkin', 'user-staff-002', 'RCP-1', 5, 'cash');
      INSERT INTO audit_logs (id, entity_type, entity_id, action) VALUES ('a1', 'user_session', 's', 'login');
      ${extraSql}
    `);
    phone.offline.retireSampleStore(await phone.client.ensureDbReady());
    return phone;
  };

  it("loses it when nobody used it", async () => {
    const { client, offline, sqlite } = await withSampleStore();
    expect(offline.needsOfflineSetup(await client.ensureDbReady())).toBe(true);
    expect(count(sqlite, "sales")).toBe(0);
  });

  it("keeps a store in use, without the sample sales and shared passwords", async () => {
    const { client, offline, queries, sqlite } = await withSampleStore(`
      INSERT INTO sales (id, customer_id, user_id, receipt_number, total_amount, payment_mode)
      VALUES ('sale-0b8f3c1e-1111-4222-8333-444455556666', 'cust-walkin', 'user-admin-001', 'RCP-2', 9, 'cash');
    `);
    const db = await client.ensureDbReady();
    expect(count(sqlite, "sales")).toBe(1);

    const signIn = (identifier: string, password: string, newPassword?: string) =>
      queries.authenticateWithCredentials(db, { identifier, password, newPassword });
    await expect(signIn("staff", "shared-password")).rejects.toThrow(/Invalid/);
    await expect(signIn("sample", "wrong", "my own password")).rejects.toThrow(/Invalid/);
    await expect(signIn("sample", "shared-password")).rejects.toThrow(/new password/);
    await signIn("sample", "shared-password", "my own password");
    await expect(signIn("sample", "shared-password")).rejects.toThrow(/Invalid/);

    offline.retireSampleStore(db);
    await signIn("sample", "my own password");
  });
});

describe("the phone in a cloud store", () => {
  const cloudPhone = async () => {
    const phone = await freshPhone();
    const db = await phone.client.ensureDbReady();
    phone.sqlite.execSync(`
      INSERT INTO users (id, username, email, password_hash) VALUES ('ama', 'ama', 'ama@example.com', 'x');
      INSERT INTO settings (id, user_id, tax_rate) VALUES ('s', 'ama', 0.05);
      INSERT INTO product_categories (id, user_id, name) VALUES ('cat', 'ama', 'Drinks');
      INSERT INTO products (id, user_id, category_id, name, cost_price, unit_price, stock_quantity)
      VALUES ('p1', 'ama', 'cat', 'Milo', 1, 5, 100);
    `);
    const { SyncedApiClient } = await load("api/syncedAdapter.ts");
    const { listAllOutboxItems } = await load("db/syncStore.ts");
    const { ApiError } = await load("api/httpAdapter.ts");
    const sentOnline: Record<string, unknown>[] = [];
    const unreachable = async (input: Record<string, unknown>) => {
      sentOnline.push(input);
      throw new ApiError("No connection", 0);
    };
    const api = new SyncedApiClient(
      { createSale: unreachable, createCustomer: unreachable },
      () => ({ tenantId: "store-1", userId: "ama" }),
      () => null,
    );
    const queued = () =>
      (listAllOutboxItems(db) as { payloadJson: string }[]).map((item) =>
        JSON.parse(item.payloadJson),
      );
    return { ...phone, api, sentOnline, queued };
  };

  it("sends the same ID, number, time and price that the customer's receipt shows", async () => {
    const { api, sentOnline, queued, sqlite } = await cloudPhone();
    const receipts = [];
    for (let i = 0; i < 20; i += 1) {
      receipts.push(
        await api.createSale({
          paymentMode: "cash",
          applyTax: true,
          // The cart was filled before a price change reached the phone
          items: [{ productId: "p1", quantity: 1, unitPrice: 4 }],
        }),
      );
    }
    const payloads = queued();
    expect(payloads).toHaveLength(20);
    expect(new Set(payloads.map((sale) => sale.receiptNo)).size).toBe(20);
    for (const receipt of receipts) {
      expect(payloads).toContainEqual(
        expect.objectContaining({
          id: receipt.id,
          receiptNo: receipt.receiptNo,
          saleDate: receipt.saleDate,
          taxRate: 0.05,
          recordedOffline: true,
        }),
      );
      expect(receipt.totalAmount).toBe(4.2);
    }
    expect(sentOnline[0].recordedOffline).toBeUndefined();
    expect(count(sqlite, "sales")).toBe(20);
  });

  it("uses one ID for a new record on the phone and on the server", async () => {
    const { api, queued } = await cloudPhone();
    const customer = await api.createCustomer({ name: "Efua" });
    expect(queued()[0].id).toBe(customer.id);
  });

  it("fetches every page of changes, also when a live event arrives meanwhile", async () => {
    await cloudPhone();
    const { SyncEngine } = await load("api/syncEngine.ts");
    const asked: number[] = [];
    const pages: Record<number, { latestCursor: number; hasMore: boolean }> = {
      0: { latestCursor: 500, hasMore: true },
      500: { latestCursor: 700, hasMore: false },
      700: { latestCursor: 900, hasMore: false },
    };
    const engine = new SyncEngine(
      {
        syncDelta: async (cursor: number) => {
          asked.push(cursor);
          if (cursor === 500) {
            await engine.handleSseFrame(
              `event: sync\ndata: ${JSON.stringify({ cursor: 900, entityType: "customer", entityId: "c", action: "delete" })}`,
            );
          }
          return { events: [], resetRequired: false, ...pages[cursor] };
        },
        syncReportAndReconcileConflicts: async () => ({ resolvedMutations: [] }),
      },
      () => "token",
      () => ({ tenantId: "store-1", userId: "ama" }),
    );
    await engine.catchUpDelta();
    expect(asked).toEqual([0, 500, 700]);
    expect(engine.getState().lastCursor).toBe(900);
  });
});
