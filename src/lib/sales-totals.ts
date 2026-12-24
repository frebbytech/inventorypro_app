/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Knex } from "knex";
import db from "@/db/knex";

/**
 * Totals of completed sales for the dashboards.
 *
 * The database keeps `sales_month_totals` and `product_sales_totals` up to date with every sale,
 * so an all-time figure does not have to read all sales again.
 */

export interface SalesOf {
  tenantId: string;
  /** Only the sales of this person. */
  userId?: string;
}

interface Total {
  orders: number;
  revenuePesewas: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function scoped(table: string, { tenantId, userId }: SalesOf): Knex.QueryBuilder {
  const query = db(table).where(`${table}.tenant_id`, tenantId);
  return userId ? query.where(`${table}.user_id`, userId) : query;
}

/** The first and last moment of a day, given as `2026-12-24`. */
export function dayRange(day: string): [string, string] {
  return [`${day}T00:00:00.000Z`, `${day}T23:59:59.999Z`];
}

/** Totals by month, given as `2026-12`. */
export async function monthTotals(of: SalesOf): Promise<Map<string, Total>> {
  const rows = await scoped("sales_month_totals", of)
    .select("month")
    .sum({ orders: "sales", revenue: "revenue_pesewas" })
    .groupBy("month");
  return new Map(
    rows.map((row: any) => [
      row.month,
      { orders: Number(row.orders), revenuePesewas: Number(row.revenue) },
    ]),
  );
}

export function addUp(totals: Iterable<Total>): Total {
  const sum = { orders: 0, revenuePesewas: 0 };
  for (const total of totals) {
    sum.orders += total.orders;
    sum.revenuePesewas += total.revenuePesewas;
  }
  return sum;
}

/** The last days up to today, oldest first, with the days that have no sales. */
export async function dailyTotals(
  of: SalesOf,
  days: number,
  now = new Date(),
): Promise<(Total & { day: string })[]> {
  const dayBefore = (count: number) =>
    new Date(now.getTime() - count * DAY_MS).toISOString().slice(0, 10);
  const rows = await scoped("sales", of)
    .where("status", "completed")
    .where("date", ">=", dayRange(dayBefore(days - 1))[0])
    .select(db.raw("substr(date, 1, 10) AS day"))
    .count({ orders: "*" })
    .sum({ revenue: "total_amount_pesewas" })
    .groupByRaw("substr(date, 1, 10)");
  const byDay = new Map<string, any>(rows.map((row: any) => [row.day, row]));
  return Array.from({ length: days }, (_, index) => {
    const day = dayBefore(days - 1 - index);
    const row = byDay.get(day);
    return {
      day,
      orders: Number(row?.orders) || 0,
      revenuePesewas: Number(row?.revenue) || 0,
    };
  });
}

export interface ProductTotal {
  id: string;
  name: string;
  unitPrice: number;
  category: string | null;
  quantity: number;
  revenuePesewas: number;
}

/** All-time totals of every product that was sold. */
export async function productTotals(of: SalesOf): Promise<ProductTotal[]> {
  const rows = await scoped("product_sales_totals", of)
    .join("products as p", "p.id", "product_sales_totals.product_id")
    .leftJoin("product_categories as c", "c.id", "p.category_id")
    .select("p.id", "p.name", "p.unit_price", "c.name as category")
    .sum({
      quantity: "product_sales_totals.quantity",
      revenue: "product_sales_totals.revenue_pesewas",
    })
    .groupBy("p.id")
    // Sales that were all refunded leave a zero.
    .havingRaw("SUM(product_sales_totals.quantity) > 0");
  return rows.map((row: any) => ({
    id: row.id,
    name: row.name,
    unitPrice: Number(row.unit_price) || 0,
    category: row.category,
    quantity: Number(row.quantity),
    revenuePesewas: Number(row.revenue),
  }));
}
