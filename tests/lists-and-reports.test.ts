import { beforeEach, describe, expect, it } from "vitest";
import { getExportRows } from "@/actions/lists";
import { getComprehensiveAdminDashboardData } from "@/actions/dashboard";
import { GET as salesGet } from "@/app/api/mobile/v1/sales/route";
import { POST as refundPost } from "@/app/api/mobile/v1/sales/[id]/refund/route";
import db from "@/db/knex";
import { loadList, salesTotals } from "@/lib/lists";
import { summarizeSales } from "@/lib/sales-report";
import { loadSearchParams } from "@/lib/searchparams";
import { generateId } from "@/utils/generator";
import { openStore } from "./helpers/store";

let store: Awaited<ReturnType<typeof openStore>>;
beforeEach(async () => {
  store = await openStore();
});

const viewer = (role: "admin" | "member") => ({
  id: role === "admin" ? store.adminId : store.cashierId,
  tenant_id: store.tenantId,
  role,
});
const list = (name: Parameters<typeof loadList>[0], role: "admin" | "member", search = "") =>
  loadList(name, viewer(role), loadSearchParams(search));

/** The kept totals next to the same totals counted again from the sales. */
async function keptAndCounted() {
  const of = { tenant_id: store.tenantId };
  const months = await db("sales_month_totals")
    .where(of)
    .whereNot("sales", 0)
    .select("user_id", "month", "sales", "revenue_pesewas")
    .orderBy(["user_id", "month"]);
  const countedMonths = await db("sales")
    .where({ ...of, status: "completed" })
    .select("user_id", db.raw("substr(date, 1, 7) AS month"))
    .select(db.raw("COUNT(*) AS sales, SUM(total_amount_pesewas) AS revenue_pesewas"))
    .groupByRaw("1, 2")
    .orderByRaw("1, 2");
  const products = await db("product_sales_totals")
    .where(of)
    .whereNot("quantity", 0)
    .select("user_id", "product_id", "quantity", "revenue_pesewas")
    .orderBy(["user_id", "product_id"]);
  const countedProducts = await db("sale_items as i")
    .join("sales as s", "s.id", "i.sales_id")
    .where({ "s.tenant_id": store.tenantId, "s.status": "completed" })
    .select("s.user_id", "i.product_id")
    .select(
      db.raw("SUM(i.quantity) AS quantity, SUM(i.quantity * i.unit_price_pesewas) AS revenue_pesewas"),
    )
    .groupByRaw("1, 2")
    .orderByRaw("1, 2");
  return { kept: { months, products }, counted: { months: countedMonths, products: countedProducts } };
}

describe("totals that are kept up to date", () => {
  it("stay the same as adding up all sales, whatever happens to a sale", async () => {
    const check = async () => {
      const { kept, counted } = await keptAndCounted();
      expect(kept).toEqual(counted);
      return kept;
    };
    const ids: string[] = [];
    for (const who of ["cashier", "admin", "cashier", "cashier"] as const) {
      ids.push((await store.sell(who)).body.id);
    }
    expect((await check()).products).toHaveLength(2);

    await store.call("admin", refundPost, { reason: "Broken" }, ids[0]);
    await check();
    await db("sales").where("id", ids[1]).update({ date: "2025-01-31 23:59:59", total_amount: 7.5 });
    expect((await check()).months).toHaveLength(2);
    await db("sale_items").where("sales_id", ids[2]).update({ quantity: 5, unit_price: 3 });
    await check();
    await db("sale_items").where("sales_id", ids[2]).del();
    await check();
    await db("sale_items").where("sales_id", ids[3]).del();
    await db("sales").where("id", ids[3]).del();
    await check();
    await db("sales").where("id", ids[0]).update({ status: "completed" });
    expect((await check()).products).toHaveLength(2);
  });

  it("feed the dashboard", async () => {
    await store.sell("cashier");
    const refunded = (await store.sell("admin")).body.id;
    await store.call("admin", refundPost, { reason: "Broken" }, refunded);
    store.signInOnWeb("admin");
    const { data } = await getComprehensiveAdminDashboardData();
    expect(data?.metrics).toMatchObject({
      totalRevenueAllTime: 20,
      totalOrdersAllTime: 1,
      totalUnitsSoldAllTime: 2,
      todayRevenue: 20,
      thisMonthRevenue: 20,
      yesterdayRevenue: 0,
    });
    expect(data?.salesOverTime30d).toHaveLength(30);
    expect(data?.salesOverTime7d.at(-1)).toMatchObject({ revenue: 20, orders: 1 });
    expect(data?.topProductsByRevenue).toMatchObject([{ name: "Milo", revenue: 20, quantity: 2 }]);
  });
});

describe("sale dates", () => {
  it("are saved in one format, also when they come in another", async () => {
    const { id } = (await store.sell("admin")).body;
    const dates = {
      "2026-03-01 08:30:00": "2026-03-01T08:30:00.000Z",
      "2026-03-01T08:30:00Z": "2026-03-01T08:30:00.000Z",
      "2026-03-01T09:30:00+01:00": "2026-03-01T08:30:00.000Z",
      "2026-03-01": "2026-03-01T00:00:00.000Z",
    };
    for (const [date, saved] of Object.entries(dates)) {
      await db("sales").where({ id }).update({ date });
      expect((await db("sales").where({ id }).first()).date).toBe(saved);
    }
  });
});

describe("profit", () => {
  it("uses the cost when the item was sold", async () => {
    await store.sell("admin");
    await db("products").where("id", store.productId).update({ cost_price: 9 });
    await store.sell("admin");
    const { totals } = await summarizeSales(store.tenantId, {});
    // 4 sold for 10. Two cost 5 and two cost 9.
    expect(totals).toMatchObject({ grossRevenue: 40, estimatedCost: 28, grossProfit: 12 });
  });

  it("leaves refunded sales out of the report", async () => {
    await store.sell("admin");
    const { id } = (await store.sell("admin")).body;
    await store.call("admin", refundPost, { reason: "Broken" }, id);
    const { totals } = await summarizeSales(store.tenantId, {});
    expect(totals).toMatchObject({
      completedCount: 1,
      refundedCount: 1,
      grossRevenue: 20,
      refundedAmount: 20,
      totalUnitsSold: 2,
    });
  });
});

describe("lists", () => {
  async function addProducts(names: string[], tenantId = store.tenantId) {
    const example = await db("products").where("id", store.productId).first();
    await db("products").insert(
      names.map((name, index) => ({
        ...example,
        id: generateId(),
        tenant_id: tenantId,
        name,
        barcode: `${generateId()}`,
        created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      })),
    );
  }

  it("load one page, with every row on exactly one page", async () => {
    await addProducts(Array.from({ length: 24 }, (_, index) => `Item ${index}`));
    const pages = await Promise.all(
      [1, 2, 3].map((page) => list("products", "admin", `page=${page}&limit=10`)),
    );
    expect(pages.map((page) => page.records.length)).toEqual([10, 10, 5]);
    expect(pages[0].total_records).toBe(25);
    const names = pages.flatMap((page) => page.records.map((row) => (row as { name: string }).name));
    expect(new Set(names).size).toBe(25);
    // A page that is too high shows the last one, and nobody gets the whole table.
    expect((await list("products", "admin", "page=99&limit=10")).records).toHaveLength(5);
    expect((await list("products", "admin", "limit=-1")).records).toHaveLength(1);
  });

  it("find words in any order, and take % and _ as they are", async () => {
    await addProducts(["Rice 50% off", "Rice brown", "Long grain rice"]);
    const found = async (q: string) =>
      (await list("products", "admin", `q=${encodeURIComponent(q)}`)).records
        .map((row) => (row as { name: string }).name)
        .sort();
    expect(await found("RICE long")).toEqual(["Long grain rice"]);
    expect(await found("50%")).toEqual(["Rice 50% off"]);
    expect(await found("_")).toEqual([]);
    expect(await found("' OR 1=1 --")).toEqual([]);
  });

  it("sort by a column of the list only", async () => {
    await addProducts(["B", "A"]);
    const names = async (search: string) =>
      (await list("products", "admin", search)).records.map((row) => (row as { name: string }).name);
    expect(await names("sortBy=name&sortOrder=asc")).toEqual(["A", "B", "Milo"]);
    expect(await names("sortBy=name&sortOrder=desc")).toEqual(["Milo", "B", "A"]);
    expect(await names("sortBy=constructor")).toHaveLength(3);
    expect(await names(`sortBy=${encodeURIComponent("name; DROP TABLE sales")}`)).toHaveLength(3);
  });

  it("show a cashier only their own sales, and no employees", async () => {
    await store.sell("cashier");
    await store.sell("admin");
    expect((await list("sales", "admin")).total_records).toBe(2);
    expect((await list("sales", "member")).records).toMatchObject([{ total_amount: 20 }]);
    expect(await salesTotals(viewer("member"), loadSearchParams("q=Walk-in"))).toEqual({
      count: 1,
      revenue: 20,
    });
    expect((await list("users", "admin")).total_records).toBe(1);
    expect((await list("users", "member")).records).toEqual([]);

    store.signInOnWeb("cashier");
    expect(await getExportRows("sales", "", 0)).toHaveLength(1);
    expect(await getExportRows("sales", "", 1)).toEqual([]);
    expect(await getExportRows("users", "", 0)).toEqual([]);
    expect(await getExportRows("sqlite_master", "", 0)).toEqual([]);
  });

  it("never show the rows of another shop", async () => {
    const other = await openStore();
    await other.sell("admin");
    for (const name of ["sales", "products", "customers", "logs", "users"] as const) {
      const { records } = await loadList(name, viewer("admin"), loadSearchParams("limit=100"));
      expect(JSON.stringify(records)).not.toContain(other.tenantId);
      expect(JSON.stringify(records)).not.toContain(other.productId);
    }
    expect((await list("sales", "admin")).total_records).toBe(0);
  });

  it("add up the sales of the chosen days", async () => {
    const old = (await store.sell("admin")).body.id;
    await store.sell("admin");
    await db("sales").where("id", old).update({ date: "2026-02-28T23:59:59.500Z" });
    const day = (date: string) =>
      `date=${encodeURIComponent(JSON.stringify({ from: `${date}T00:00:00.000Z`, to: `${date}T00:00:00.000Z` }))}`;
    expect(await salesTotals(viewer("admin"), loadSearchParams(day("2026-02-28")))).toEqual({
      count: 1,
      revenue: 20,
    });
    expect((await list("sales", "admin", day("2026-02-28"))).records).toMatchObject([{ sale_id: old }]);
    expect((await list("sales", "admin", day("2026-02-27"))).total_records).toBe(0);
  });
});

describe("sales on the phone", () => {
  it("can be searched and filtered beyond the newest ones", async () => {
    const { id } = (await store.sell("admin")).body;
    await store.sell("admin");
    await store.call("admin", refundPost, { reason: "Broken" }, id);
    const find = async (search: string) =>
      (await store.call("admin", (req) => salesGet(new Request(`${req.url}?${search}`, { headers: req.headers })), {}))
        .body;
    expect(await find("status=refunded")).toMatchObject([{ id, status: "refunded" }]);
    expect(await find("status=completed")).toHaveLength(1);
    expect(await find("q=walk-in&dateRange=today")).toHaveLength(2);
    expect(await find("q=nobody")).toHaveLength(0);
  });
});
