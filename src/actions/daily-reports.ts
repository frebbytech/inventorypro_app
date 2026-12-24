/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import db from "@/db/knex";

import { DailySalesReport, Result } from "@/types/globals";
import { generateId } from "@/utils/generator";
import { currencyFormatter } from "@/config/formatter";
import { getCurrentUser } from "./_actions";
import { getSettings } from "./settings";
import { createNotification } from "@/lib/notifications";
import { createActivityLog } from "@/lib/activity-log";
import { revalidatePath } from "next/cache";
import { queueMessages } from "@/lib/outbox";
import { toCedis } from "@/lib/money";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import { dayRange } from "@/lib/sales-totals";
const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || "Africa/Accra";

/**
 * Format date to YYYY-MM-DD
 */
function getTodayDateString(d?: Date): string {
  const dateObj = d || new Date();
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, "0");
  const day = String(dateObj.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Generate (or calculate) Daily Sales Report metrics for a target date and tenant
 */
async function generateDailySalesReport(
  targetDateStr?: string,
  tenantIdOverride?: string,
  createdByOverride?: string,
): Promise<Result<DailySalesReport>> {
  try {
    const dateStr = targetDateStr || getTodayDateString();
    const currentUser = await getCurrentUser().catch(() => null);
    const tenantId =
      tenantIdOverride || currentUser?.tenant_id || DEFAULT_TENANT_ID;

    if (!tenantIdOverride && !currentUser?.id) {
      return Result.fail("Unauthorized");
    }

    // 1. Fetch sales for the target date within this tenant
    const salesForDate = await db("v_sale_summary")
      .select("*")
      .where("tenant_id", tenantId)
      .whereBetween("sale_date", dayRange(dateStr));

    let totalSalesAmount = 0;
    const totalTransactions = salesForDate.length;
    let completedTransactions = 0;
    let cancelledTransactions = 0;

    const paymentModes: Record<string, number> = {
      cash: 0,
      card: 0,
      transfer: 0,
      mobile_money: 0,
    };

    const cashierMap: Record<
      string,
      { name: string; sales: number; count: number }
    > = {};

    for (const sale of salesForDate) {
      if (sale.status !== "completed") {
        if (sale.status !== "pending") cancelledTransactions++;
        continue;
      }

      completedTransactions++;
      const amount = Number(sale.total_amount_pesewas) || 0;
      totalSalesAmount += amount;

      const mode = (sale.payment_mode || "cash").toLowerCase();
      if (mode.includes("card")) paymentModes.card += amount;
      else if (mode.includes("transfer")) paymentModes.transfer += amount;
      else if (
        mode.includes("momo") ||
        mode.includes("mobile") ||
        mode.includes("qr")
      )
        paymentModes.mobile_money += amount;
      else paymentModes.cash += amount;

      const cashierName = sale.user_name || sale.user_username || "Staff";
      if (!cashierMap[cashierName]) {
        cashierMap[cashierName] = { name: cashierName, sales: 0, count: 0 };
      }
      cashierMap[cashierName].sales += amount;
      cashierMap[cashierName].count += 1;
    }

    // 2. Fetch sale items to calculate cost price, profit, and top products
    const itemsForDate = await db("v_sale_items_detail")
      .select("*")
      .where({ tenant_id: tenantId, status: "completed" })
      .whereBetween("sale_date", dayRange(dateStr));

    let totalCost = 0;
    let totalItemsSold = 0;
    const productSalesMap: Record<
      string,
      { name: string; quantity: number; revenue: number }
    > = {};

    for (const item of itemsForDate) {
      const qty = Number(item.quantity) || 0;
      const lineTotal = qty * (Number(item.unit_price_pesewas) || 0);

      totalItemsSold += qty;
      totalCost += qty * (Number(item.cost_price_pesewas) || 0);

      const pName = item.product_name || item.name || "Product";
      if (!productSalesMap[pName]) {
        productSalesMap[pName] = { name: pName, quantity: 0, revenue: 0 };
      }
      productSalesMap[pName].quantity += qty;
      productSalesMap[pName].revenue += lineTotal;
    }

    const grossProfit = totalSalesAmount - totalCost;

    const topProducts = Object.values(productSalesMap)
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5)
      .map((product) => ({ ...product, revenue: toCedis(product.revenue) }));

    const cashierSummary = Object.values(cashierMap).map((cashier) => ({
      ...cashier,
      sales: toCedis(cashier.sales),
    }));
    const paymentBreakdown = Object.fromEntries(
      Object.entries(paymentModes).map(([mode, amount]) => [mode, toCedis(amount)]),
    );

    // 3. Upsert into daily_sales_reports table scoped by tenant_id
    const existingReport = await db("daily_sales_reports")
      .where({ report_date: dateStr, tenant_id: tenantId })
      .first();

    const reportId = existingReport?.id || generateId();

    const reportData = {
      id: reportId,
      tenant_id: tenantId,
      report_date: dateStr,
      generated_at: db.fn.now(),
      total_sales_amount: toCedis(totalSalesAmount),
      total_sales_amount_pesewas: totalSalesAmount,
      total_transactions: totalTransactions,
      completed_transactions: completedTransactions,
      cancelled_transactions: cancelledTransactions,
      total_items_sold: totalItemsSold,
      total_cost: toCedis(totalCost),
      total_cost_pesewas: totalCost,
      gross_profit: toCedis(grossProfit),
      gross_profit_pesewas: grossProfit,
      payment_breakdown: JSON.stringify(paymentBreakdown),
      top_products: JSON.stringify(topProducts),
      cashier_summary: JSON.stringify(cashierSummary),
      status:
        existingReport?.status === "dispatched" ? "dispatched" : "generated",
      created_by: createdByOverride || currentUser?.id || "system",
      updated_at: db.fn.now(),
    };

    if (existingReport) {
      await db("daily_sales_reports")
        .where({ id: existingReport.id, tenant_id: tenantId })
        .update(reportData);
    } else {
      await db("daily_sales_reports").insert(reportData);
    }

    const reportRecord: DailySalesReport = (await db("daily_sales_reports")
      .where({ id: reportId, tenant_id: tenantId })
      .first()) as DailySalesReport;

    return Result.ok(reportRecord);
  } catch (error: any) {
    console.error("Error generating daily sales report:", error);
    return Result.fail(
      "Unable to generate the daily sales report right now. Please try again.",
    );
  }
}

interface DispatchOptions {
  dateStr?: string;
  /** Send it again, also when it was sent before. */
  force?: boolean;
}

type DispatchResult = Result<{ report: DailySalesReport; dispatchSummary: any }>;

/** Send the daily sales report to all admins of the store, over the channels in the settings. */
export async function sendDailySalesReport(options: DispatchOptions = {}): Promise<DispatchResult> {
  const result = await dispatchDailyReport(options);
  try {
    revalidatePath("/admin/reports/daily");
    revalidatePath("/admin/summary");
    revalidatePath("/admin/settings");
  } catch {
    // The phone's request has no page to load again.
  }
  return result;
}

/** The scheduled job sends it in the name of one admin, and only to them. */
export async function sendDailySalesReportAuto(
  options: DispatchOptions & { userId: string },
): Promise<DispatchResult> {
  return dispatchDailyReport(options, options.userId);
}

async function dispatchDailyReport(
  { dateStr = getTodayDateString(), force = false }: DispatchOptions,
  onlyAdminId?: string,
): Promise<DispatchResult> {
  try {
    const currentUser = await getCurrentUser();
    if (
      !currentUser ||
      (onlyAdminId && currentUser.id !== onlyAdminId) ||
      !["admin", "super_admin", "manager"].includes(currentUser.role)
    ) {
      return Result.fail("Unauthorized: admin access required");
    }
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const existingReport = await db("daily_sales_reports")
      .where({ report_date: dateStr, tenant_id: tenantId })
      .first();
    if (existingReport?.status === "dispatched" && !force) {
      return Result.ok({
        report: existingReport as DailySalesReport,
        dispatchSummary: readJson(existingReport.dispatch_logs, {}),
      });
    }

    const [{ data: settings }, admins, reportRes] = await Promise.all([
      getSettings(),
      db("users")
        .select("id", "email", "phonenumber")
        .where("tenant_id", tenantId)
        .whereIn("role", ["admin", "super_admin", "manager"])
        .modify((query) => {
          if (onlyAdminId) query.where("id", onlyAdminId);
        }),
      generateDailySalesReport(dateStr, tenantId, currentUser.id),
    ]);
    if (!reportRes.success || !reportRes.data) {
      return Result.fail(reportRes.message || "Could not generate report for dispatch");
    }
    const report = reportRes.data;

    const channels = readJson<string[]>(settings?.eod_channels, ["in_app", "email", "sms"]);
    const targetEmail = settings?.eod_admin_email || currentUser.email || admins[0]?.email;
    const targetPhone =
      settings?.eod_admin_phone || currentUser.phonenumber || admins[0]?.phonenumber;
    const total = currencyFormatter(report.total_sales_amount);
    const profit = currencyFormatter(report.gross_profit);
    const summary: Record<string, any> = { sent_at: new Date().toISOString() };

    if (channels.includes("in_app")) {
      const results = await Promise.all(
        admins.map((admin: { id: string }) =>
          createNotification({
            tenant_id: tenantId,
            user_id: admin.id,
            type: "report",
            title: `📊 EOD Daily Sales Report (${dateStr})`,
            message: `End of business hour summary: Total Revenue: ${total} | Orders: ${report.completed_transactions} | Profit: ${profit}`,
            reference_type: "daily_sales_report",
            reference_id: report.id,
          }),
        ),
      );
      const recipientCount = results.filter((result) => result.success).length;
      summary.in_app = {
        sent: recipientCount > 0,
        recipientCount,
        failedCount: results.length - recipientCount,
      };
    }

    // The queue sends these, tries again when that fails, and notes the outcome in Messages.
    const addToMessages = async (channel: "email" | "sms", subject: string, content: string) => {
      const id = generateId();
      await db("broadcast_messages").insert({
        id,
        tenant_id: tenantId,
        sender_id: currentUser.id,
        sender_name: "Automated Sales Reporter",
        recipient_group: "admin",
        channel,
        subject,
        content,
        recipient_count: 1,
        status: "queued",
        created_at: db.fn.now(),
      });
      return id;
    };

    if (channels.includes("email") && (settings?.notification_email ?? true)) {
      if (targetEmail) {
        const subject = `📊 Daily Sales Report for ${dateStr} - ${total}`;
        const text = `Daily Sales Summary for ${dateStr}:\n- Total Sales: ${total}\n- Completed Orders: ${report.completed_transactions}\n- Items Sold: ${report.total_items_sold}\n- Gross Profit: ${profit}`;
        const broadcastId = await addToMessages("email", subject, text);
        await queueMessages([
          { tenantId, broadcastId, channel: "email", content: { to: targetEmail, subject, text } },
        ]);
        summary.email = { sent: true, queued: true, targetEmail };
      } else {
        summary.email = { sent: false, skipped: true, reason: "No target email configured" };
      }
    }

    if (channels.includes("sms") && (settings?.notification_sms ?? true)) {
      if (targetPhone) {
        const message = `[STORE EOD REPORT ${dateStr}] Sales: ${total} | Orders: ${report.completed_transactions} | Profit: ${profit}.`;
        const broadcastId = await addToMessages("sms", "Daily Sales SMS", message);
        await queueMessages([
          {
            tenantId,
            broadcastId,
            channel: "sms",
            content: { to: [targetPhone], message, senderId: "InvPro" },
          },
        ]);
        summary.sms = { sent: true, queued: true, targetPhone };
      } else {
        summary.sms = { sent: false, skipped: true, reason: "No target phone configured" };
      }
    }

    const isComplete = summary.in_app?.sent ?? true;
    await db("daily_sales_reports")
      .where({ id: report.id, tenant_id: tenantId })
      .update({
        status: isComplete ? "dispatched" : "partial",
        dispatch_logs: JSON.stringify(summary),
        updated_at: db.fn.now(),
      });

    await createActivityLog({
      activity_type: "daily_sales_report_sent",
      title: `Daily Sales Report sent for ${dateStr}`,
      description: `Dispatched via ${channels.join(", ")} | Revenue: ${total}`,
      metadata: { report_id: report.id, dispatchResults: summary },
    }).catch(() => {});

    const updatedReport = (await db("daily_sales_reports")
      .where({ id: report.id, tenant_id: tenantId })
      .first()) as DailySalesReport;
    return Result.ok({ report: updatedReport, dispatchSummary: summary });
  } catch (error: any) {
    console.error("Failed to send daily sales report:", error);
    return Result.fail(error?.message || "Failed to send daily sales report");
  }
}

function readJson<T>(text: string | null | undefined, fallback: T): T {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Fetch list of all historical daily sales reports for the current tenant
 */
export async function getDailySalesReports(
  limit: number = 30,
): Promise<Result<DailySalesReport[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const reports = await db("daily_sales_reports")
      .where("tenant_id", tenantId)
      .select("*")
      .orderBy("report_date", "desc")
      .limit(limit);

    return Result.ok(reports);
  } catch (error: any) {
    console.error("Failed to fetch daily sales reports:", error);
    return Result.fail(error?.message || "Failed to fetch daily sales reports");
  }
}

/**
 * Get a single daily sales report by ID or date within the current tenant
 */
export async function getDailySalesReportById(
  idOrDate: string,
): Promise<Result<DailySalesReport>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const report = await db("daily_sales_reports")
      .where("tenant_id", tenantId)
      .andWhere((qb) => qb.where("id", idOrDate).orWhere("report_date", idOrDate))
      .first();

    if (!report) {
      return await generateDailySalesReport(idOrDate, tenantId, currentUser.id);
    }

    return Result.ok(report as DailySalesReport);
  } catch (error: any) {
    console.error("Failed to fetch daily sales report by ID:", error);
    return Result.fail(error?.message || "Failed to fetch daily sales report");
  }
}

function getBusinessLocalTime(timeZone: string, date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return {
    hour: Number(parts.find((p) => p.type === "hour")?.value ?? "0"),
    minute: Number(parts.find((p) => p.type === "minute")?.value ?? "0"),
  };
}

function getBusinessLocalDateString(timeZone: string, date: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(date);
}

export async function checkAndSendEODReportAuto(): Promise<
  Result<{ triggered: boolean; message: string }>
> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) {
      return Result.fail("Unauthorized");
    }
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const settingsRes = await getSettings();
    const settings = settingsRes.data;

    if (!settings || settings.eod_report_enabled === false) {
      return Result.ok({
        triggered: false,
        message: "EOD Sales Report auto-trigger is disabled in settings",
      });
    }

    const now = new Date();
    const timeZone = BUSINESS_TIMEZONE;
    const todayDateStr = getBusinessLocalDateString(timeZone, now);

    const existingReport = await db("daily_sales_reports")
      .where({ report_date: todayDateStr, tenant_id: tenantId })
      .first();

    if (existingReport && existingReport.status === "dispatched") {
      return Result.ok({
        triggered: false,
        message: "Today's Daily Sales Report has already been sent",
      });
    }

    const closingTime = settings.eod_business_closing_time || "18:00";
    const [closeHour, closeMin] = closingTime.split(":").map(Number);
    const { hour: currentHour, minute: currentMin } = getBusinessLocalTime(
      timeZone,
      now,
    );

    const isAfterOrAtClosing =
      currentHour > closeHour ||
      (currentHour === closeHour && currentMin >= (closeMin || 0));

    if (!isAfterOrAtClosing) {
      return Result.ok({
        triggered: false,
        message: `Business hours not yet closed (Closing time: ${closingTime} ${timeZone}).`,
      });
    }

    try {
      await db("eod_dispatch_locks").insert({
        id: generateId(),
        tenant_id: tenantId,
        report_date: todayDateStr,
        status: "processing",
        claimed_at: db.fn.now(),
      });
    } catch {
      return Result.ok({
        triggered: false,
        message: "Another dispatch is already in progress for today",
      });
    }

    try {
      const sendRes = await sendDailySalesReport({ dateStr: todayDateStr });
      if (sendRes.success) {
        await db("eod_dispatch_locks")
          .where({ report_date: todayDateStr, tenant_id: tenantId })
          .update({ status: "completed", claimed_at: db.fn.now() })
          .catch(() => {});
        return Result.ok({
          triggered: true,
          message: `Daily Sales Report automatically generated and dispatched for ${todayDateStr}!`,
        });
      }
      await db("eod_dispatch_locks")
        .where({ report_date: todayDateStr, tenant_id: tenantId })
        .delete();
      return Result.fail(sendRes.message || "Dispatch failed");
    } catch (err) {
      await db("eod_dispatch_locks")
        .where({ report_date: todayDateStr, tenant_id: tenantId })
        .delete();
      throw err;
    }
  } catch (error: any) {
    console.error("Auto EOD trigger check error:", error);
    return Result.fail(
      error?.message || "Failed to run auto EOD trigger check",
    );
  }
}
