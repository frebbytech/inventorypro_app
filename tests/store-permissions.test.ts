import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  getApiSettings,
  testEmailConnection,
  testSmsConnection,
  updateApiSettings,
} from "@/actions/api-settings";
import { createProductSales } from "@/actions/sales";
import {
  createSupplierTransaction,
  deleteSupplierTransaction,
} from "@/actions/supplier-transactions";
import { GET as getFile } from "@/app/api/files/[folder]/[fileName]/route";
import db from "@/db/knex";
import {
  registerWorkspaceAccount,
  type SessionUser,
} from "@/lib/auth";
import { getDecryptedApiCredentials } from "@/lib/api-credentials";
import { runWithAuthContext } from "@/lib/request-context";
import { ensureSecuritySchema } from "@/lib/security";
import { sendSms } from "@/lib/sms";
import { scopeSyncEventsForUser, type SyncEventDto } from "@/lib/sync-delta";
import type { CartItem, PaymentMode } from "@/types/globals";
import { generateId } from "@/utils/generator";

let admin: SessionUser;
let member: SessionUser;
let supplierId = "";
let productId = "";

const asAdmin = <T>(fn: () => Promise<T>) => runWithAuthContext(admin, fn);
const asMember = <T>(fn: () => Promise<T>) => runWithAuthContext(member, fn);

async function readStock(): Promise<number> {
  const row = await db("products").where("id", productId).first("stock_quantity");
  return Number(row.stock_quantity);
}

beforeAll(async () => {
  await ensureSecuritySchema();
  const suffix = generateId("perm").slice(-8);
  const account = await registerWorkspaceAccount({
    storeName: `Permission Store ${suffix}`,
    username: `perm_${suffix}`,
    email: `perm_${suffix}@example.com`,
    password: "Password123!",
  });
  admin = account.user;

  const memberId = generateId();
  await db("users").insert({
    id: memberId,
    tenant_id: admin.tenant_id,
    username: `cashier_${suffix}`,
    email: `cashier_${suffix}@example.com`,
    firstname: "Test",
    lastname: "Cashier",
    role: "member",
    password_hash: "unused",
  });
  member = {
    ...admin,
    id: memberId,
    username: `cashier_${suffix}`,
    email: `cashier_${suffix}@example.com`,
    role: "member",
  };

  const categoryId = generateId();
  await db("product_categories").insert({
    id: categoryId,
    tenant_id: admin.tenant_id,
    user_id: admin.id,
    name: `Category ${suffix}`,
  });
  productId = generateId();
  await db("products").insert({
    id: productId,
    tenant_id: admin.tenant_id,
    user_id: admin.id,
    category_id: categoryId,
    name: "Milo 400g",
    description: "",
    barcode: "",
    cost_price: 30,
    unit_price: 45.1,
    stock_quantity: 10,
  });
  supplierId = generateId();
  await db("suppliers").insert({
    id: supplierId,
    tenant_id: admin.tenant_id,
    user_id: admin.id,
    name: "Main Supplier",
    company_name: "Main Supplier Ltd",
  });
});

describe("SMS and email credentials", () => {
  it("are closed to members", async () => {
    const results = await asMember(() =>
      Promise.all([
        getApiSettings(),
        updateApiSettings({ smtp_user: "attacker@example.com" }),
        testSmsConnection("0240000000"),
        testEmailConnection(),
      ]),
    );
    expect(results.map((result) => result.message)).toEqual(
      Array(4).fill("Not authorized"),
    );
  });

  it("cannot be sent to a server the administrator did not enter them for", async () => {
    const saved = await asAdmin(() =>
      updateApiSettings({
        smtp_host: "smtp.example.com",
        smtp_port: 587,
        smtp_user: "shop@example.com",
        smtp_password: "mail-password",
        arkessel_api_key: "sms-key",
      }),
    );
    expect(saved.success).toBe(true);

    for (const change of [
      { smtp_host: "smtp.attacker.example.net" },
      { smtp_host: "127.0.0.1", smtp_password: "x" },
      { smtp_host: "metadata.internal", smtp_password: "x" },
      { smtp_host: "smtp.example.com", smtp_port: 6379 },
      { arkessel_base_url: "https://attacker.example.net/collect" },
      { arkessel_base_url: "https://sms.arkesel.com.attacker.example.net/" },
    ]) {
      const result = await asAdmin(() => updateApiSettings(change));
      expect(result.success, JSON.stringify(change)).toBe(false);
    }

    const credentials = await getDecryptedApiCredentials(admin.tenant_id);
    expect(credentials?.smtp).toMatchObject({
      host: "smtp.example.com",
      pass: "mail-password",
    });
  });

  it("are not sent to an unsafe address saved before this check existed", async () => {
    await db("api_settings")
      .where("tenant_id", admin.tenant_id)
      .update({ arkessel_base_url: "http://169.254.169.254/latest" });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await sendSms({
      to: "0240000000",
      message: "Hello",
      tenantId: admin.tenant_id,
    });
    expect(result.success).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("supplier transactions", () => {
  const delivery = (quantity: number) => ({
    supplier_id: supplierId,
    items: [
      { product_id: productId, product_name: "Milo 400g", quantity, unit_price: 30 },
    ],
  });

  it("can only be recorded and deleted by an administrator", async () => {
    const stockBefore = await readStock();
    expect(
      (await asMember(() => createSupplierTransaction(delivery(50) as never)))
        .success,
    ).toBe(false);
    expect(await readStock()).toBe(stockBefore);

    const created = await asAdmin(() =>
      createSupplierTransaction(delivery(5) as never),
    );
    expect(created.success).toBe(true);
    expect(await readStock()).toBe(stockBefore + 5);

    const id = created.data!.id;
    expect((await asMember(() => deleteSupplierTransaction(id))).success).toBe(
      false,
    );
    expect((await asAdmin(() => deleteSupplierTransaction(id))).success).toBe(
      true,
    );
    expect(
      await db("audit_logs").where({ entity_id: id, action: "delete" }).first(),
    ).toBeTruthy();
  });

  it("cannot lower stock with a negative quantity", async () => {
    const stockBefore = await readStock();
    const result = await asAdmin(() =>
      createSupplierTransaction(delivery(-3) as never),
    );
    expect(result.success).toBe(false);
    expect(await readStock()).toBe(stockBefore);
  });
});

describe("web sales", () => {
  const sell = (item: Partial<CartItem>, totalAmount: number, mode = "cash") =>
    asMember(() =>
      createProductSales(
        {
          checkout_id: generateId(),
          customer: { name: "Walk-in Customer" },
          total_amount: totalAmount,
          payment_mode: mode as PaymentMode,
        },
        [{ id: productId, name: "Milo", quantity: 3, unit_price: 45.1, ...item }],
      ),
    );

  it("save the total worked out from the store's own prices", async () => {
    const result = await sell({}, 0.01);
    expect(result.success).toBe(true);
    expect(result.data?.totalAmount).toBe(135.3);
    expect(result.data?.products[0].name).toBe("Milo 400g");

    const sale = await db("sales")
      .where("id", result.data!.transactionId)
      .first("total_amount");
    expect(Number(sale.total_amount)).toBe(135.3);
  });

  it("are saved once when the same checkout is sent again", async () => {
    const stockBefore = await readStock();
    const checkout = {
      checkout_id: generateId(),
      customer: { name: "Walk-in Customer" },
      total_amount: 45.1,
    };
    const cart = [{ id: productId, name: "Milo", quantity: 1, unit_price: 45.1 }];
    const first = await asMember(() => createProductSales(checkout, cart));
    const again = await asMember(() => createProductSales(checkout, cart));
    expect(again.data).toEqual(first.data);
    expect(await readStock()).toBe(stockBefore - 1);
  });

  it("reject a changed price, a part quantity and an unknown payment method", async () => {
    const stockBefore = await readStock();
    const customersBefore = await db("customers").count({ total: "id" }).first();

    const cheaper = await sell({ unit_price: 0.01 }, 0.03);
    expect(cheaper.success).toBe(false);
    expect(cheaper.message).toContain("Milo 400g");
    expect((await sell({ quantity: 0.5 }, 22.55)).success).toBe(false);
    expect((await sell({}, 135.3, "credit")).success).toBe(false);

    expect(await readStock()).toBe(stockBefore);
    expect(await db("customers").count({ total: "id" }).first()).toEqual(
      customersBefore,
    );
  });
});

describe("live feed", () => {
  const event = (overrides: Partial<SyncEventDto>): SyncEventDto => ({
    cursor: 1,
    tenantId: "tenant",
    entityType: "notification",
    entityId: "n1",
    action: "upsert",
    payload: null,
    actorUserId: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  });

  it("hides other people's notifications and staff records from members", () => {
    const events = [
      event({ entityId: "mine", payload: { userId: "cashier" } }),
      event({ entityId: "theirs", payload: { userId: "owner" } }),
      event({ entityType: "employee", entityId: "owner" }),
      event({ entityType: "product", entityId: "p1" }),
    ];
    const visible = scopeSyncEventsForUser(events, {
      userId: "cashier",
      role: "member",
    });
    expect(visible.map((e) => e.entityId)).toEqual(["mine", "p1"]);
    expect(scopeSyncEventsForUser(events, { userId: "", role: "" })).toEqual([]);
  });
});

describe("file route", () => {
  const status = async (folder: string, fileName: string) =>
    (
      await getFile(new Request("http://localhost/"), {
        params: Promise.resolve({ folder, fileName }),
      })
    ).status;

  it("serves product images and nothing else", async () => {
    expect(
      await status("products", "01a0caf4-245e-743a-87b4-00ac1733bde4.webp"),
    ).toBe(200);
    expect(await status("..", "../../.env")).toBe(404);
    expect(await status("products", "../../../package.json")).toBe(404);
    expect(await status("products", "..\\..\\..\\package.json")).toBe(404);
    expect(await status("../..", "package.json")).toBe(404);
    expect(await status("..", "favicon.png")).toBe(404);
  });
});
