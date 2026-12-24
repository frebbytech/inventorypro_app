import { POST as productsPost } from "@/app/api/mobile/v1/products/route";
import { POST as salesPost } from "@/app/api/mobile/v1/sales/route";
import db from "@/db/knex";
import { COOKIE_NAME, createUserSession, registerWorkspaceAccount } from "@/lib/auth";
import { generateId } from "@/utils/generator";
import { getTestCookieJar } from "../setup";

/** A new shop with an admin, a cashier and one product with 50 in stock. */
export async function openStore() {
  const code = generateId().slice(-10);
  const { tenant, user } = await registerWorkspaceAccount({
    storeName: `Rules ${code}`,
    slug: `rules-${code}`,
    username: `rules_${code}`,
    email: `rules_${code}@example.com`,
    password: "Password123!",
  });
  const cashierId = generateId();
  await db("users").insert({
    id: cashierId,
    tenant_id: tenant.id,
    username: `cashier_${code}`,
    email: `cashier_${code}@example.com`,
    firstname: "Esi",
    lastname: "Cashier",
    password_hash: "x",
    role: "member",
  });
  const session = { tenantId: tenant.id, tenantSlug: tenant.slug };
  const tokens = {
    admin: await createUserSession({
      ...session,
      userId: user.id,
      username: user.username,
      role: "admin",
    }),
    cashier: await createUserSession({
      ...session,
      userId: cashierId,
      username: `cashier_${code}`,
      role: "member",
    }),
  };
  type Who = keyof typeof tokens;
  const call = async (
    who: Who,
    handler: (req: Request, context: any) => Promise<Response>,
    body: object,
    id = "",
  ) => {
    const res = await handler(
      new Request("http://localhost/api", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokens[who]}`,
          "X-Client-Mutation-Id": generateId(),
        },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) },
    );
    return { status: res.status, body: await res.json() };
  };
  const product = await call("admin", productsPost, {
    name: "Milo",
    unitPrice: 10,
    costPrice: 5,
    stockQuantity: 50,
  });
  const productId = String(product.body.id);
  const sell = (who: Who, discountAmount = 0, extra = {}) =>
    call(who, salesPost, {
      customerName: "Walk-in Customer",
      paymentMode: "cash",
      discountAmount,
      items: [{ productId, quantity: 2, unitPrice: 10 }],
      ...extra,
    });
  return {
    tenantId: tenant.id,
    adminId: user.id,
    cashierId,
    productId,
    call,
    sell,
    signInOnWeb: (who: Who) => getTestCookieJar().set(COOKIE_NAME, tokens[who]),
    allow: (settings: object) =>
      db("settings").where("tenant_id", tenant.id).update(settings),
    stock: async () =>
      Number((await db("products").where("id", productId).first()).stock_quantity),
    audits: (entityId: string) =>
      db("audit_logs").where({ tenant_id: tenant.id, entity_id: entityId }),
  };
}
