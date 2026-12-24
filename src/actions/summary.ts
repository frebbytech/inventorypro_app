/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import db from "@/db/knex";
import { TotalCounts } from "@/types/globals";
import { checkRole } from "@/utils/roles";
import { format } from "date-fns";
import { getCurrentUser } from "./_actions";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import { toCedis } from "@/lib/money";
import { addUp, dailyTotals, monthTotals, productTotals } from "@/lib/sales-totals";

export type TopProducts = {
  browser: number | string;
  visitors: number | string;
  fill: string;
};

// ──────────────────────────────────────────────────────────────
// Global Sales Summary (admin or all)
// ──────────────────────────────────────────────────────────────


export async function getSalesSummaryByUser(userId: string) {
  try {
    const isMember = await checkRole("member");
    const currentUser = await getCurrentUser();
    if (!isMember || !currentUser?.id || !userId) {
      throw new Error("Not authorized");
    }

    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;
    const effectiveUserId =
      currentUser.role === "admin" ? userId : currentUser.id;

    // Top 5 recent sales for this user
    const topFiveRecentSales = await db("v_sale_summary")
      .select(
        "sale_id as id",
        "customer_name",
        "user_id",
        "user_name",
        "sale_date",
        "total_amount",
        "payment_mode",
        "status",
        "item_count",
      )
      .where({
        tenant_id: tenantId,
        user_id: effectiveUserId,
        status: "completed",
      })
      .orderBy("sale_date", "desc")
      .limit(5);

    // Today's sales for user
    const of = { tenantId, userId: effectiveUserId };
    const now = new Date();
    const [months, lastSevenDays, products] = await Promise.all([
      monthTotals(of),
      dailyTotals(of, 7, now),
      productTotals(of),
    ]);

    const lowStockProducts = await db("products")
      .where("tenant_id", tenantId)
      .andWhere("stock_quantity", "<", 5)
      .count("id as count")
      .first()
      .then((r: any) => Number(r?.count) || 0);

    const stockAlert = await db("products")
      .select("id", "name", "stock_quantity as stock")
      .where("tenant_id", tenantId)
      .andWhere("stock_quantity", "<", 5)
      .orderBy("stock_quantity", "asc")
      .limit(50);

    // Unread notifications for the current user
    const unreadNotifications = await db("notifications")
      .where({ tenant_id: tenantId, user_id: effectiveUserId, is_read: false })
      .count("id as count")
      .first()
      .then((r: any) => Number(r?.count) || 0);

    // Top 5 sold products for this user (via sales made by this user)
    const topFiveSoldProducts = products
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, 10)
      .map(({ id, name, quantity }) => ({ id, name, quantity, revenue: 0 }));

    const monthsOfYear = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];

    const revenueOf = (month: Date) =>
      toCedis(months.get(format(month, "yyyy-MM"))?.revenuePesewas ?? 0);
    const totalMonthlySales = monthsOfYear.map((month, index) => ({
      month,
      value: revenueOf(new Date(now.getFullYear(), index, 1)),
    }));

    const salesForLastSevenDays = lastSevenDays.map(({ day, orders, revenuePesewas }) => ({
      date: format(new Date(day), "MMM d"),
      revenue: toCedis(revenuePesewas),
      orders,
    }));

    const counts: TotalCounts = {
      topFiveRecentSales: topFiveRecentSales || [],
      todaySales: toCedis(lastSevenDays[6].revenuePesewas),
      salesForLastSevenDays: salesForLastSevenDays || [],
      thisMonthSales: revenueOf(now),
      totalSalesAmount: toCedis(addUp(months.values()).revenuePesewas),
      topFiveSoldProducts: topFiveSoldProducts || [],
      totalMonthlySales: totalMonthlySales || [],
      lowStockCount: lowStockProducts || 0,
      unreadNotifications: unreadNotifications || 0,
      stockAlerts: stockAlert || [],
    };

    return counts;
  } catch (error: any) {
    console.error("Failed to fetch sales summary for user:", error);
    return {
      topFiveRecentSales: [],
      todaySales: 0,
      thisMonthSales: 0,
      totalSalesAmount: 0,
      topFiveSoldProducts: [],
      totalMonthlySales: [],
    };
  }
}
