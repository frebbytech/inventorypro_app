import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Owner {
  tenantId: string;
  userId: string;
}
interface QueuedItem {
  clientMutationId: string;
  status: string;
}

// Loaded by path because the root type check resolves "@/" to the web app.
const load = (file: string) =>
  import(path.resolve(import.meta.dirname, "../../mobile/src", file));

const ama: Owner = { tenantId: "store-1", userId: "ama" };
const kofi: Owner = { tenantId: "store-1", userId: "kofi" };

const snapshotFor = ({ tenantId, userId }: Owner) => ({
  latestCursor: 7,
  syncedAt: "2026-12-23T10:00:00.000Z",
  tenant: { id: tenantId, name: "Shop", slug: "shop" },
  user: {
    id: userId,
    username: userId,
    email: `${userId}@example.com`,
    firstname: "",
    lastname: "",
    role: "member",
  },
  store: { storeName: "Shop" },
  categories: [],
  products: [],
  customers: [],
  suppliers: [],
  restocks: [],
  sales: [],
  saleItems: [],
});

describe("sales waiting on the phone", async () => {
  const { ensureDbReady, resetDatabaseForCloudSync } = await load("db/client.ts");
  const store = await load("db/syncStore.ts");
  const { SyncEngine } = await load("api/syncEngine.ts");
  const { ApiError } = await load("api/httpAdapter.ts");

  let sent: string[] = [];
  let server: (mutationId: string) => void = () => {};

  const engineFor = (owner: Owner) =>
    new SyncEngine(
      {
        rawRequest: async (
          _endpoint: string,
          options: { clientMutationId: string },
        ) => {
          server(options.clientMutationId);
          sent.push(options.clientMutationId);
        },
        syncBootstrap: async () => snapshotFor(owner),
        syncReportAndReconcileConflicts: async () => ({ resolvedMutations: [] }),
        syncMerge: async () => ({ ok: true }),
      },
      () => "token",
      () => owner,
    );

  const queueSale = async (owner: Owner, clientMutationId: string) =>
    store.enqueueOutboxMutation(await ensureDbReady(), owner, {
      clientMutationId,
      entityType: "sale",
      operation: "create",
      endpoint: "/api/mobile/v1/sales",
      method: "POST",
      payload: { items: [] },
    });

  const waiting = async (): Promise<Record<string, string>> =>
    Object.fromEntries(
      (store.listAllOutboxItems(await ensureDbReady()) as QueuedItem[]).map(
        (item) => [item.clientMutationId, item.status],
      ),
    );

  beforeEach(async () => {
    sent = [];
    server = () => {};
    const db = await ensureDbReady();
    store.removeOutboxItemsByClientMutationIds(db, Object.keys(await waiting()));
  });

  it("are uploaded before the store is downloaded at sign-in", async () => {
    await queueSale(ama, "sale-1");
    await engineFor(ama).bootstrapAndHydrate();
    expect(sent).toEqual(["sale-1"]);
    expect(await waiting()).toEqual({});
  });

  it("survive a download when they cannot be uploaded yet", async () => {
    await queueSale(ama, "sale-1");
    server = () => {
      throw new ApiError("Busy", 503);
    };
    await engineFor(ama).bootstrapAndHydrate();
    expect(await waiting()).toEqual({ "sale-1": "pending" });
  });

  it("are counted for the store, also when someone else made them", async () => {
    const db = await ensureDbReady();
    expect(store.getWaitingUploads(db, ama.tenantId)).toEqual({ waiting: 0, waitingMinutes: 0 });
    await queueSale(ama, "sale-1");
    vi.useFakeTimers({ now: Date.now() + 3 * 60 * 60 * 1000 + 1000, toFake: ["Date"] });
    await queueSale(kofi, "sale-2");
    expect(store.getWaitingUploads(db, ama.tenantId)).toEqual({ waiting: 2, waitingMinutes: 180 });
    expect(store.getWaitingUploads(db, "store-2").waiting).toBe(0);
    vi.useRealTimers();
  });

  it("are not uploaded in another person's name or to another store", async () => {
    await queueSale(ama, "sale-1");
    const kofiEngine = engineFor(kofi);
    await kofiEngine.bootstrapAndHydrate();
    await engineFor({ ...ama, tenantId: "store-2" }).bootstrapAndHydrate();
    expect(sent).toEqual([]);
    expect(await kofiEngine.listOutboxItems()).toEqual([]);
    expect(kofiEngine.getState()).toMatchObject({
      pendingOutboxCount: 0,
      heldOutboxCount: 1,
    });

    await kofiEngine.discardConflicts();
    await engineFor(ama).bootstrapAndHydrate();
    expect(sent).toEqual(["sale-1"]);
  });

  it("wait for the next sign-in when the session has expired", async () => {
    await queueSale(ama, "sale-1");
    await queueSale(ama, "sale-2");
    let attempts = 0;
    server = () => {
      attempts += 1;
      throw new ApiError("Expired", 401);
    };
    await engineFor(ama).flushOutbox();
    expect(attempts).toBe(1);
    expect(await waiting()).toEqual({ "sale-1": "pending", "sale-2": "pending" });
  });

  it("are marked for attention when the server refuses one, and the rest go on", async () => {
    await queueSale(ama, "sale-1");
    await queueSale(ama, "sale-2");
    server = (id) => {
      if (id === "sale-1") throw new ApiError("Not enough stock", 409);
    };
    await engineFor(ama).flushOutbox();
    expect(sent).toEqual(["sale-2"]);
    expect(await waiting()).toEqual({ "sale-1": "conflict" });
  });

  it("are kept when the phone's storage is full and the cache is cleared", async () => {
    await engineFor(ama).bootstrapAndHydrate();
    await queueSale(ama, "sale-1");
    const db = await resetDatabaseForCloudSync();
    expect(store.getSyncMetaValue(db, "tenant_id")).toBeNull();
    expect(await waiting()).toEqual({ "sale-1": "pending" });
  });

  it("block a merge, which would record them twice", async () => {
    await queueSale(ama, "sale-1");
    await expect(engineFor(ama).mergeLocalAndBootstrap()).rejects.toThrow(
      /waiting/,
    );
    expect(await waiting()).toEqual({ "sale-1": "pending" });
  });

  it("queued by an older version of the app belong to the store last used", async () => {
    vi.resetModules();
    const { openDatabaseSync } = await import("../mocks/expo-sqlite");
    openDatabaseSync("inventory_pro.db").execSync(`
      CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT);
      INSERT INTO sync_meta VALUES ('tenant_id', 'store-1', '');
      CREATE TABLE sync_outbox (
        id TEXT PRIMARY KEY, client_mutation_id TEXT NOT NULL UNIQUE,
        entity_type TEXT NOT NULL, operation TEXT NOT NULL, endpoint TEXT NOT NULL,
        method TEXT NOT NULL, payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', retry_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO sync_outbox (id, client_mutation_id, entity_type, operation, endpoint, method, payload_json)
      VALUES ('1', 'old-sale', 'sale', 'create', '/api/mobile/v1/sales', 'POST', '{}');
    `);
    const upgraded = await (await load("db/client.ts")).ensureDbReady();
    const { listPendingOutboxItems } = await load("db/syncStore.ts");
    expect(listPendingOutboxItems(upgraded, ama)).toHaveLength(1);
    expect(
      listPendingOutboxItems(upgraded, { ...ama, tenantId: "store-2" }),
    ).toHaveLength(0);
  });
});

describe("opening the app without a connection", async () => {
  const { isSessionRejected, readStoredToken } = await load(
    "api/offlineSession.ts",
  );
  const { ApiError } = await load("api/httpAdapter.ts");
  const tokenWith = (claims: object) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

  it("ends the session only when the server says so", () => {
    expect(isSessionRejected(new ApiError("Expired", 401))).toBe(true);
    expect(isSessionRejected(new ApiError("Suspended", 403))).toBe(true);
    expect(isSessionRejected(new ApiError("Offline", 0))).toBe(false);
    expect(isSessionRejected(new ApiError("Timeout", 408))).toBe(false);
    expect(isSessionRejected(new ApiError("Down", 503))).toBe(false);
  });

  it("uses a stored sign-in until it expires", () => {
    const claims = { userId: "ama", tenantId: "store-1", username: "Amã", exp: 2_000 };
    expect(readStoredToken(tokenWith(claims), 1_999_000)).toEqual(ama);
    expect(readStoredToken(tokenWith(claims), 2_000_000)).toBeNull();
    expect(readStoredToken("damaged", 0)).toBeNull();
  });
});
