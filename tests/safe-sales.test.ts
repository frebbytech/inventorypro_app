import { beforeAll, describe, expect, it, vi } from "vitest";
import { POST as salesPost } from "@/app/api/mobile/v1/sales/route";
import { POST as productsPost } from "@/app/api/mobile/v1/products/route";
import { GET as deltaGet } from "@/app/api/mobile/v1/sync/delta/route";
import { POST as mergePost } from "@/app/api/mobile/v1/sync/merge/route";
import db from "@/db/knex";
import {
  createUserSession,
  ensureAuthSchema,
  registerWorkspaceAccount,
} from "@/lib/auth";
import { ensureSecuritySchema } from "@/lib/security";
import { createTenantSyncSseResponse } from "@/lib/sse-stream";
import { insertSyncEvent } from "@/lib/sync-bus";
import {
  resolveSyncConflict,
  upsertReportedSyncConflict,
} from "@/lib/sync-conflicts";
import { applyMultiTenantSchema } from "@/lib/tenant-schema";
import { generateId } from "@/utils/generator";

type Handler = (req: Request) => Promise<Response>;

const HOUR_MS = 60 * 60 * 1000;
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * HOUR_MS).toISOString();

async function openStore() {
  const code = generateId().slice(-10);
  const { tenant, user } = await registerWorkspaceAccount({
    storeName: `Safe Sales ${code}`,
    slug: `safe-${code}`,
    username: `safe_${code}`,
    email: `safe_${code}@example.com`,
    password: "Password123!",
  });
  const token = await createUserSession({
    userId: user.id,
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    username: user.username,
    role: "admin",
  });
  const send = async (handler: Handler, body: object, key?: string) => {
    const res = await handler(
      new Request("http://localhost/api", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(key ? { "X-Client-Mutation-Id": key } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: await res.json() };
  };
  const addProduct = async (name: string, unitPrice: number, stock: number) => {
    const res = await send(productsPost, {
      name,
      unitPrice,
      costPrice: 1,
      stockQuantity: stock,
    });
    return String(res.body.id);
  };
  const stockOf = async (id: string) =>
    Number(
      (await db("products").where({ id, tenant_id: tenant.id }).first())
        .stock_quantity,
    );
  const sales = () =>
    db("sales").where("tenant_id", tenant.id).orderBy("date", "asc");
  return { tenantId: tenant.id, userId: user.id, token, send, addProduct, stockOf, sales };
}

let receiptCount = 0;
const phoneSale = (productId: string, unitPrice: number, overrides = {}) => ({
  id: `sale-${crypto.randomUUID()}`,
  receiptNo: `RCP-261223-T${String((receiptCount += 1)).padStart(5, "0")}`,
  saleDate: hoursAgo(5),
  customerName: "Walk-in Customer",
  paymentMode: "cash",
  items: [{ productId, quantity: 1, unitPrice }],
  ...overrides,
});

beforeAll(async () => {
  await ensureAuthSchema();
  await ensureSecuritySchema();
});

describe("sales sent by the phone", () => {
  it("records 20 offline sales exactly once, with their own times, totals and numbers", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Milo", 5.5, 100);
    const queue = Array.from({ length: 20 }, (_, i) => ({
      key: `mob-${generateId()}`,
      sale: phoneSale(productId, 5.5, {
        saleDate: hoursAgo(30 - i),
        recordedOffline: true,
        items: [{ productId, quantity: (i % 3) + 1, unitPrice: 5.5 }],
      }),
    }));

    for (const { key, sale } of queue) {
      expect((await store.send(salesPost, sale, key)).status).toBe(201);
      const again = await store.send(salesPost, sale, key);
      expect(again.body.id).toBe(sale.id);
    }

    const saved = await store.sales();
    expect(
      saved.map((s) => [s.id, s.receipt_number, s.date, Number(s.total_amount)]),
    ).toEqual(
      queue.map(({ sale }) => [
        sale.id,
        sale.receiptNo,
        sale.saleDate,
        sale.items[0].quantity * 5.5,
      ]),
    );
    const sold = queue.reduce((sum, { sale }) => sum + sale.items[0].quantity, 0);
    expect(await store.stockOf(productId)).toBe(100 - sold);
  });

  it("saves one sale when the same request arrives twice at once", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Rice", 10, 10);
    const sale = phoneSale(productId, 10);
    const key = generateId();
    await Promise.allSettled([
      store.send(salesPost, sale, key),
      store.send(salesPost, sale, key),
    ]);
    expect((await store.send(salesPost, sale, key)).body.id).toBe(sale.id);
    expect(await store.sales()).toHaveLength(1);
    expect(await store.stockOf(productId)).toBe(9);
  });

  it("answers a repeat with the receipt when the server stopped right after saving", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Soap", 4, 10);
    const sale = phoneSale(productId, 4);
    const key = generateId();
    await store.send(salesPost, sale, key);
    await db("idempotency_keys")
      .where({ tenant_id: store.tenantId, client_mutation_id: key })
      .update({ response_json: JSON.stringify({ id: sale.id }) });
    const again = await store.send(salesPost, sale, key);
    expect(again.body).toMatchObject({ id: sale.id, totalAmount: 4 });
    expect(again.body.items).toHaveLength(1);
    expect(await store.sales()).toHaveLength(1);
  });

  it("saves neither the key nor the sale when there is not enough stock", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Oil", 4, 0);
    const key = generateId();
    const sale = phoneSale(productId, 4);
    expect((await store.send(salesPost, sale, key)).status).toBe(409);
    await db("products").where("id", productId).update({ stock_quantity: 1 });
    expect((await store.send(salesPost, sale, key)).status).toBe(201);
  });

  it("refuses an old price online, and keeps it for a sale already made offline", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Sugar", 12, 10);
    const online = await store.send(salesPost, phoneSale(productId, 9));
    expect(online.status).toBe(409);
    expect(JSON.stringify(online.body)).toContain("Sugar");
    expect(await store.stockOf(productId)).toBe(10);

    const offline = await store.send(
      salesPost,
      phoneSale(productId, 9, { recordedOffline: true }),
    );
    expect(offline.body.totalAmount).toBe(9);
    const [notice] = await db("notifications").where({
      tenant_id: store.tenantId,
      reference_id: offline.body.id,
    }).whereLike("title", "Check prices%");
    expect(notice.message).toContain("Sugar");
  });

  it("uses its own clock for online sales and for a phone clock that is wrong", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Salt", 2, 10);
    await store.send(salesPost, phoneSale(productId, 2));
    for (const saleDate of ["2090-01-01T00:00:00.000Z", "2001-01-01T00:00:00.000Z", "soon"]) {
      await store.send(
        salesPost,
        phoneSale(productId, 2, { saleDate, recordedOffline: true }),
      );
    }
    for (const sale of await store.sales()) {
      expect(Math.abs(Date.parse(sale.date) - Date.now())).toBeLessThan(60_000);
    }
  });

  it("still accepts sales from older apps", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Tea", 3, 10);
    const items = [{ productId, quantity: 2 }];
    const first = await store.send(salesPost, { paymentMode: "cash", items });
    const second = await store.send(salesPost, { paymentMode: "cash", items });
    expect(first.body).toMatchObject({ receiptNo: "INVP-000001", totalAmount: 6 });
    expect(second.body.receiptNo).toBe("INVP-000002");
  });

  it("keeps the phone's details when an admin applies a held sale", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Gari", 7, 0);
    const sale = phoneSale(productId, 6, { recordedOffline: true });
    const clientMutationId = generateId();
    const held = await upsertReportedSyncConflict({
      tenantId: store.tenantId,
      reportedByUserId: store.userId,
      clientMutationId,
      entityType: "sale",
      operation: "create",
      endpoint: "/api/mobile/v1/sales",
      payloadJson: JSON.stringify(sale),
      conflictReason: "Insufficient stock",
    });
    await resolveSyncConflict({
      tenantId: store.tenantId,
      conflictId: held.id,
      actorUserId: store.userId,
      decision: "apply",
    });
    const [saved] = await store.sales();
    expect(saved).toMatchObject({
      id: sale.id,
      receipt_number: sale.receiptNo,
      date: sale.saleDate,
      total_amount: 6,
    });
    expect((await store.send(salesPost, sale, clientMutationId)).body.id).toBe(sale.id);
    expect(await store.sales()).toHaveLength(1);
  });
});

describe("receipt numbers", () => {
  it("are given anew when the phone's number is taken in the store", async () => {
    const store = await openStore();
    const other = await openStore();
    const productId = await store.addProduct("Fanta", 5, 10);
    const otherProductId = await other.addProduct("Fanta", 5, 10);
    const sale = phoneSale(productId, 5);
    const { receiptNo } = sale;
    await store.send(salesPost, sale);
    const second = await store.send(salesPost, phoneSale(productId, 5, { receiptNo }));
    const elsewhere = await other.send(
      salesPost,
      phoneSale(otherProductId, 5, { receiptNo }),
    );
    expect(second.body.receiptNo).toBe("INVP-000001");
    expect(elsewhere.body.receiptNo).toBe(receiptNo);
  });

  it("cannot be repeated by new sales, while old repeats stay as they are", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Malt", 5, 10);
    const { body } = await store.send(salesPost, phoneSale(productId, 5));
    const row = await db("sales").where("id", body.id).first();
    const old = { ...row, created_at: "2020-01-01T00:00:00.000Z" };
    await db("sales").insert({ ...old, id: generateId() });
    await db("sales").insert({ ...old, id: generateId() });
    await expect(db("sales").insert({ ...row, id: generateId() })).rejects.toThrow(
      /UNIQUE/,
    );
    await applyMultiTenantSchema(db);
    await applyMultiTenantSchema(db);
  });
});

describe("store changes", () => {
  const addEvents = async (tenantId: string, total: number) => {
    await db.transaction(async (trx) => {
      for (let i = 0; i < total; i += 1) {
        await insertSyncEvent(trx, {
          tenantId,
          entityType: "customer",
          entityId: `cust-${i}`,
          action: "delete",
        });
      }
    });
  };

  it("arrive in pages that leave nothing out", async () => {
    const store = await openStore();
    await addEvents(store.tenantId, 1100);
    const seen: string[] = [];
    let cursor = 0;
    let hasMore = true;
    while (hasMore) {
      const res = await deltaGet(
        new Request(`http://localhost/api?cursor=${cursor}`, {
          headers: { Authorization: `Bearer ${store.token}` },
        }),
      );
      const page = await res.json();
      seen.push(...page.events.map((e: { entityId: string }) => e.entityId));
      cursor = page.latestCursor;
      hasMore = page.hasMore;
    }
    expect(seen.filter((id) => id.startsWith("cust-"))).toHaveLength(1100);
  });

  it("are streamed in full, with those saved by another server", async () => {
    const store = await openStore();
    await addEvents(store.tenantId, 700);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const abort = new AbortController();
    const response = createTenantSyncSseResponse({
      req: new Request("http://localhost/api", { signal: abort.signal }),
      tenantId: store.tenantId,
      sinceCursor: 0,
      userId: store.userId,
      role: "admin",
    });
    const reader = response.body!.getReader();
    const readUntil = async (total: number) => {
      let count = 0;
      while (count < total) {
        const { value } = await reader.read();
        if (new TextDecoder().decode(value).includes("event: sync")) count += 1;
      }
    };
    await readUntil(700);
    // Saved, but not announced in this process
    await addEvents(store.tenantId, 3);
    vi.advanceTimersByTime(20_000);
    await readUntil(3);
    abort.abort();
    vi.useRealTimers();
  });
});

describe("importing a phone's own data", () => {
  it("corrects the stock of products that the store already has", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Voltic Water", 7, 50);
    const localId = "prod-local-voltic-water";
    const newId = "prod-local-new-biscuit";
    const item = (id: string, quantity: number) => ({
      productId: id,
      quantity,
      unitPrice: 7,
    });
    const payload = {
      products: [
        { id: localId, name: "Voltic Water", unitPrice: 7, stockQuantity: 40 },
        { id: newId, name: "Biscuit", unitPrice: 7, stockQuantity: 15 },
      ],
      restocks: [
        { id: `inv-${crypto.randomUUID()}`, productId: localId, quantity: 30, isOpeningStock: true },
        { id: `inv-${crypto.randomUUID()}`, productId: localId, quantity: 12 },
        { id: `inv-${crypto.randomUUID()}`, productId: newId, quantity: 20, isOpeningStock: true },
      ],
      sales: [
        { ...phoneSale(localId, 7), items: [item(localId, 2), item(newId, 5)] },
        { ...phoneSale(localId, 7), status: "refunded", items: [item(localId, 9)] },
      ],
    };

    const first = await store.send(mergePost, payload, generateId());
    expect(first.body.merged).toMatchObject({ products: 1, restocks: 2, sales: 2 });
    expect(await store.stockOf(productId)).toBe(60);
    const biscuit = await db("products")
      .where({ tenant_id: store.tenantId, name: "Biscuit" })
      .first();
    expect(biscuit.stock_quantity).toBe(15);

    // A second import finds the same records and changes nothing
    const second = await store.send(mergePost, payload, generateId());
    expect(second.body.merged).toMatchObject({ products: 0, restocks: 0, sales: 0 });
    expect(await store.stockOf(productId)).toBe(60);
  });

  it("keeps two different sales that share a receipt number", async () => {
    const store = await openStore();
    const productId = await store.addProduct("Bread", 7, 50);
    const sale = phoneSale(productId, 7);
    await store.send(salesPost, sale);
    await store.send(mergePost, {
      sales: [{ ...phoneSale(productId, 7, { receiptNo: sale.receiptNo }), saleDate: hoursAgo(9) }],
    });
    const numbers = (await store.sales()).map((s) => s.receipt_number);
    expect(new Set(numbers).size).toBe(2);
    expect(await store.stockOf(productId)).toBe(48);
  });
});
