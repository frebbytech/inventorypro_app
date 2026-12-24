import { beforeEach, describe, expect, it } from "vitest";
import { removeData } from "@/actions/_actions";
import { reverseProductSale } from "@/actions/sales";
import { updateSettings } from "@/actions/settings";
import { PATCH as stockPatch } from "@/app/api/mobile/v1/products/[id]/stock/route";
import { POST as refundPost } from "@/app/api/mobile/v1/sales/[id]/refund/route";
import db from "@/db/knex";
import { generateId } from "@/utils/generator";
import { openStore } from "./helpers/store";

let store: Awaited<ReturnType<typeof openStore>>;
beforeEach(async () => {
  store = await openStore();
});

describe("refunds and cancelled sales", () => {
  it("need an admin, unless the store lets cashiers do them", async () => {
    const saleId = (await store.sell("cashier")).body.id;
    const refund = { reason: "Wrong item" };
    expect((await store.call("cashier", refundPost, refund, saleId)).status).toBe(403);
    expect(await db("refunds").where("sale_id", saleId)).toHaveLength(0);
    expect(await store.stock()).toBe(48);

    await store.allow({ members_can_refund: 1 });
    expect((await store.call("cashier", refundPost, refund, saleId)).status).toBe(200);
    expect(await db("refunds").where("sale_id", saleId)).toMatchObject([
      { kind: "refunded", amount_pesewas: 2000, reason: "Wrong item", restocked: 1 },
    ]);
    expect(await store.stock()).toBe(50);
    expect((await store.call("admin", refundPost, refund, saleId)).status).toBe(409);
    expect(await store.stock()).toBe(50);
  });

  it("keep the sale on record with the person and the reason", async () => {
    const saleId = (await store.sell("cashier")).body.id;
    const input = { saleId, kind: "cancelled", reason: "Rang up twice", restock: false } as const;

    store.signInOnWeb("cashier");
    expect((await reverseProductSale(input)).success).toBe(false);
    store.signInOnWeb("admin");
    expect((await reverseProductSale({ ...input, reason: " " })).success).toBe(false);
    expect((await reverseProductSale(input)).success).toBe(true);

    expect(await db("sales").where("id", saleId).first()).toMatchObject({
      reversal: "cancelled",
      total_amount: 20,
    });
    expect(await db("v_sale_summary").where("sale_id", saleId).first()).toMatchObject({
      status: "cancelled",
    });
    expect(await store.stock()).toBe(48);
    const [entry] = (await store.audits(saleId)).filter((row) => row.action === "cancel");
    expect(entry).toMatchObject({ user_id: store.adminId });
    expect(entry.new_values).toContain("Rang up twice");
    expect((await removeData({ ids: [saleId], table: "sales" })).success).toBe(false);
  });
});

describe("stock changes and discounts by cashiers", () => {
  it("refuse a stock change until the store allows it, and write it down", async () => {
    const change = { delta: 5 };
    expect(
      (await store.call("cashier", stockPatch, change, store.productId)).status,
    ).toBe(403);
    expect(await store.stock()).toBe(50);
    await store.allow({ members_can_adjust_stock: 1 });
    expect(
      (await store.call("cashier", stockPatch, change, store.productId)).status,
    ).toBe(200);
    expect(await store.stock()).toBe(55);
    expect(
      (await store.audits(store.productId)).some((row) => row.user_id === store.cashierId),
    ).toBe(true);
  });

  it("stop at the store's discount limit, but not for admins", async () => {
    expect((await store.sell("cashier", 2)).status).toBe(201);
    const refused = await store.sell("cashier", 2.01);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain("10%");
    expect((await store.sell("admin", 15)).status).toBe(201);
    await store.allow({ member_discount_limit_percent: 0 });
    expect((await store.sell("cashier", 0.01)).status).toBe(403);
    expect((await store.sell("cashier")).status).toBe(201);
  });

  it("keep an offline sale with a bigger discount and tell the admins", async () => {
    const sale = await store.sell("cashier", 8, {
      id: `sale-${crypto.randomUUID()}`,
      receiptNo: `RCP-261223-${generateId().slice(-6).toUpperCase()}`,
      saleDate: new Date(Date.now() - 3_600_000).toISOString(),
      recordedOffline: true,
    });
    expect(sale.status).toBe(201);
    const notice = await db("notifications")
      .where({ tenant_id: store.tenantId, reference_id: sale.body.id })
      .whereLike("title", "Check sale%")
      .first();
    expect(notice.message).toContain("above the 10%");
  });
});

describe("store settings", () => {
  it("ignore fields that are not settings and refuse impossible values", async () => {
    const other = await openStore();
    store.signInOnWeb("admin");
    const input = {
      business_name: "New name",
      member_discount_limit_percent: 25,
      tenant_id: other.tenantId,
      user_id: other.adminId,
    };
    expect((await updateSettings(input as never)).success).toBe(true);
    const saved = await db("settings").where("tenant_id", store.tenantId).first();
    expect(saved).toMatchObject({
      business_name: "New name",
      member_discount_limit_percent: 25,
      user_id: store.adminId,
    });
    expect((await updateSettings({ member_discount_limit_percent: 101 })).success).toBe(false);
    expect((await updateSettings({ tax_rate: -1 })).success).toBe(false);

    store.signInOnWeb("cashier");
    expect((await updateSettings({ members_can_refund: true })).success).toBe(false);
  });
});
