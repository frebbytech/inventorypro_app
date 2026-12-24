/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Knex } from "knex";
import db from "@/db/knex";
import { toCedis } from "@/lib/money";

/** SQL that is true for a sale that was given back. Early versions noted it only in the details. */
export const isRefundedSql = (sale: string) =>
  `(${sale}.status = 'failed' OR (json_valid(${sale}.details) AND COALESCE(json_extract(${sale}.details, '$.refunded'), 0)))`;

const detail = (name: string) =>
  `CASE WHEN json_valid(s.details) THEN ROUND(COALESCE(json_extract(s.details, '$.${name}'), 0) * 100) ELSE 0 END`;

const PAYMENT_MODES = ["cash", "momo", "bank", "cheque"] as const;

/** The database adds up the sales, so a long period does not load every sale into the server. */
export async function summarizeSales(tenantId: string, period: { from?: string; to?: string }) {
  const inPeriod = (query: Knex.QueryBuilder) => {
    query.where("s.tenant_id", tenantId);
    if (period.from) query.where("s.date", ">=", period.from);
    if (period.to) query.where("s.date", "<=", period.to);
    return query;
  };

  const groupsQuery = db.from(
    inPeriod(
      db("sales as s").select(
        "s.user_id",
        "s.payment_mode",
        "s.total_amount_pesewas",
        db.raw(
          `CASE WHEN ${isRefundedSql("s")} THEN 'refunded' ELSE s.status END AS outcome,
           ${detail("discountAmount")} AS discount,
           ${detail("taxAmount")} AS tax`,
        ),
      ),
    ).as("t"),
  );

  const [groups, products]: [any[], any[]] = await Promise.all([
    groupsQuery
      .select("user_id", "payment_mode", "outcome")
      .count({ count: "*" })
      .sum({ amount: "total_amount_pesewas", discount: "discount", tax: "tax" })
      .groupBy("user_id", "payment_mode", "outcome"),
    inPeriod(db("sales as s"))
      .join("sale_items as i", "i.sales_id", "s.id")
      .leftJoin("products as p", "p.id", "i.product_id")
      .where("s.status", "completed")
      .whereRaw(`NOT ${isRefundedSql("s")}`)
      .select("i.product_id", "p.name")
      .select(
        db.raw(
          `SUM(i.quantity) AS units,
           SUM(i.quantity * i.unit_price_pesewas) AS revenue,
           SUM(i.quantity * COALESCE(i.cost_price_pesewas, p.cost_price_pesewas, 0)) AS cost`,
        ),
      )
      .groupBy("i.product_id"),
  ]);

  const add = (rows: any[], column: string) =>
    rows.reduce((sum, row) => sum + (Number(row[column]) || 0), 0);
  const completed = groups.filter((group) => group.outcome === "completed");
  const refunded = groups.filter((group) => group.outcome === "refunded");

  const completedCount = add(completed, "count");
  const revenue = add(completed, "amount");
  const cost = add(products, "cost");

  const cashiers = new Map<string, { salesCount: number; revenue: number }>();
  for (const group of completed) {
    const id = String(group.user_id || "");
    const cashier = cashiers.get(id) ?? { salesCount: 0, revenue: 0 };
    cashier.salesCount += Number(group.count);
    cashier.revenue += Number(group.amount) || 0;
    cashiers.set(id, cashier);
  }

  return {
    totals: {
      completedCount,
      refundedCount: add(refunded, "count"),
      grossRevenue: toCedis(revenue),
      refundedAmount: toCedis(add(refunded, "amount")),
      totalDiscount: toCedis(add(completed, "discount")),
      totalTax: toCedis(add(completed, "tax")),
      estimatedCost: toCedis(cost),
      grossProfit: toCedis(revenue - cost),
      profitMarginPercent: revenue > 0 ? ((revenue - cost) / revenue) * 100 : 0,
      averageOrderValue: completedCount > 0 ? toCedis(revenue) / completedCount : 0,
      totalUnitsSold: add(products, "units"),
      paymentBreakdown: PAYMENT_MODES.map((paymentMode) => {
        const paid = completed.filter((group) => (group.payment_mode || "cash") === paymentMode);
        const amount = add(paid, "amount");
        return {
          paymentMode,
          count: add(paid, "count"),
          amount: toCedis(amount),
          sharePercent: revenue > 0 ? (amount / revenue) * 100 : 0,
        };
      }),
      topProducts: products
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 10)
        .map((product) => ({
          productId: String(product.product_id),
          productName: String(product.name || "Product"),
          unitsSold: Number(product.units),
          revenue: toCedis(Number(product.revenue) || 0),
        })),
    },
    totalTransactions: add(groups, "count"),
    /** By user id, the biggest first. */
    cashiers: [...cashiers]
      .sort(([, a], [, b]) => b.revenue - a.revenue)
      .map(([userId, cashier]) => ({ userId, ...cashier, revenue: toCedis(cashier.revenue) })),
  };
}
