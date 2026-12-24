import { NextResponse } from "next/server";
import db from "@/db/knex";
import {
  emitSyncEvent,
  publishSyncEvent,
  runWithIdempotency,
} from "@/lib/sync-bus";
import {
  extractClientMutationId,
  getDateRangeStartIso,
  getSaleReceiptDetailDto,
  getTenantStoreProfile,
  normalizeUtcTimestamp,
  parseTzOffsetMinutes,
  withMobileAuth,
} from "@/lib/mobile-api";
import { queueMessages } from "@/lib/outbox";
import { notifyAdminsOfMemberSale } from "@/lib/member-sale-alerts";
import { readPhoneSale, recordSale } from "@/lib/record-sale";
import { generateId } from "@/utils/generator";
import { parseSaleDetails } from "@/lib/sale-details";
import { getStorePermissions } from "@/lib/store-permissions";
import { isRefundedSql } from "@/lib/sales-report";
import { alertAboutFailedSale } from "@/lib/failed-sales";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return withMobileAuth(req, async ({ tenantId }) => {
    const url = new URL(req.url);
    const q = url.searchParams.get("q")?.trim().toLowerCase() || "";
    const paymentMode = url.searchParams.get("paymentMode")?.trim() || "all";
    const statusFilter = url.searchParams.get("status")?.trim() || "all";
    const dateRange = (url.searchParams.get("dateRange")?.trim() || "all") as
      | "today"
      | "7d"
      | "30d"
      | "all";
    const tzOffsetMinutes = parseTzOffsetMinutes(
      url.searchParams.get("tzOffsetMinutes"),
    );

    const startIso = getDateRangeStartIso(dateRange, tzOffsetMinutes);

    let query = db("sales as s")
      .leftJoin("customers as c", "s.customer_id", "c.id")
      .leftJoin("users as u", "s.user_id", "u.id")
      .where("s.tenant_id", tenantId)
      .select(
        "s.*",
        "c.name as customer_name",
        "c.phonenumber as customer_phone",
        "u.username as cashier_name",
      )
      .orderBy("s.date", "desc")
      .limit(250);

    if (startIso) query = query.where("s.date", ">=", startIso);
    if (paymentMode && paymentMode !== "all") {
      query = query.where("s.payment_mode", paymentMode);
    }

    if (statusFilter === "refunded") {
      query = query.whereRaw(isRefundedSql("s"));
    } else if (statusFilter !== "all") {
      query = query.where("s.status", statusFilter).whereRaw(`NOT ${isRefundedSql("s")}`);
    }
    if (q) {
      const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      query = query.where((any) => {
        for (const column of ["s.receipt_number", "c.name", "u.username"]) {
          any.orWhereRaw("?? LIKE ? ESCAPE '\\'", [column, pattern]);
        }
      });
    }

    const salesRows = await query;
    const saleIds = salesRows.map((s: any) => s.id);
    const itemCounts = new Map<string, number>();
    if (saleIds.length > 0) {
      const counts = await db("sale_items")
        .where("tenant_id", tenantId)
        .whereIn("sales_id", saleIds)
        .groupBy("sales_id")
        .select("sales_id", db.raw("COALESCE(SUM(quantity), COUNT(*)) as item_count"));
      for (const row of counts) {
        itemCounts.set(String(row.sales_id), Number(row.item_count ?? 0));
      }
    }

    const mapped = salesRows.map((s: any) => {
        const details = parseSaleDetails(s.details);
        const isRefunded = s.status === "failed" || Boolean(details.refunded);
        const status = (isRefunded ? "refunded" : s.status || "completed") as
          | "completed"
          | "pending"
          | "failed"
          | "refunded";
        const totalAmount = Number(s.total_amount ?? 0);

        return {
          id: String(s.id),
          receiptNo: String(s.receipt_number || `INVP-${String(s.id).slice(0, 8)}`),
          customerName: String(s.customer_name || "Walk-in Customer"),
          customerPhone: s.customer_phone || undefined,
          cashierName: String(s.cashier_name || "Staff"),
          saleDate: normalizeUtcTimestamp(s.date || s.created_at),
          totalAmount,
          amountPaid: Number(details.amountPaid ?? totalAmount),
          discount: Number(details.discountAmount ?? 0),
          tax: Number(details.taxAmount ?? 0),
          paymentMode: (s.payment_mode || "cash") as
            | "cash"
            | "momo"
            | "bank"
            | "cheque",
          status,
          itemCount: itemCounts.get(String(s.id)) ?? 0,
        };
      });

    return NextResponse.json(mapped);
  });
}

export async function POST(req: Request) {
  return withMobileAuth(req, async ({ session, tenantId, clientMutationId }) => {
    const body = await req.json().catch(() => ({}));
    const mutationId = extractClientMutationId(req, body) || clientMutationId;

    const result = await runWithIdempotency({
      tenantId,
      clientMutationId: mutationId,
      endpoint: "POST:/api/mobile/v1/sales",
      handler: async (claim) => {
        const store = await getTenantStoreProfile(tenantId, session);
        const phoneSale = readPhoneSale(body, Number(store.taxRate ?? 0));

        const sale = await db.transaction(async (trx) => {
          const { discountLimitPercent } = await getStorePermissions(
            trx,
            tenantId,
            session.role,
          );
          const recorded = await recordSale(trx, {
            ...phoneSale,
            discountLimitPercent,
            tenantId,
            cashierId: session.id,
            actorUserId: session.id,
          });
          await claim(trx, {
            id: recorded.saleId,
            receiptNo: recorded.receiptNumber,
            totalAmount: recorded.totalAmount,
          });
          return recorded;
        });
        const { saleId } = sale;

        for (const evt of sale.events) {
          publishSyncEvent(evt);
        }

        const nowIso = new Date().toISOString();
        const lowStockAlerts = sale.products
          .map((product) => ({
            id: product.id,
            name: product.name,
            stock: product.remainingStock,
            threshold: Number(
              product.lowStockThreshold ?? store.stockAlertThreshold ?? 5,
            ),
          }))
          .filter((alert) => alert.stock <= alert.threshold);

        // Fire notifications outside tx safely
        const pushItems: Array<{
          userId: string;
          title: string;
          body: string;
          data: Record<string, unknown>;
        }> = [];
        for (const alert of lowStockAlerts) {
          const notifId = generateId();
          const title = `Low Stock: ${alert.name}`;
          const message = `${alert.name} has reached ${alert.stock} units (threshold ${alert.threshold}).`;
          const inserted = await db("notifications")
            .insert({
              id: notifId,
              tenant_id: tenantId,
              user_id: session.id,
              type: "product",
              title,
              message,
              reference_type: "product_low_stock",
              reference_id: alert.id,
              is_read: 0,
              created_at: nowIso,
              updated_at: nowIso,
            })
            .then(() => true)
            .catch(() => false);
          if (inserted) {
            await emitSyncEvent({
              tenantId,
              entityType: "notification",
              entityId: notifId,
              action: "upsert",
              payload: { userId: session.id, user_id: session.id },
              actorUserId: session.id,
            });
            pushItems.push({
              userId: session.id,
              title,
              body: message,
              data: {
                notificationId: notifId,
                type: "low_stock",
                referenceType: "product",
                referenceId: alert.id,
              },
            });
          }
        }
        if (pushItems.length > 0) {
          await queueMessages([{ tenantId, channel: "push", content: { items: pushItems } }]);
        }

        const totalUnitsSold = sale.products.reduce(
          (sum, product) => sum + product.quantity,
          0,
        );
        const memberFullname =
          [session.firstname, session.lastname]
            .filter(Boolean)
            .join(" ")
            .trim() || session.username;
        const receipt = await getSaleReceiptDetailDto(tenantId, saleId, session);
        await notifyAdminsOfMemberSale({
          tenantId,
          saleId,
          receiptNumber: sale.receiptNumber,
          totalAmount: sale.totalAmount,
          itemCount: totalUnitsSold,
          paymentMode: phoneSale.paymentMode,
          customerName: phoneSale.customerName,
          currency: store.currency,
          member: {
            id: session.id,
            role: session.role,
            fullname: memberFullname,
            username: session.username,
          },
        });
        return {
          statusCode: 201,
          body: receipt,
        };
      },
    }).catch(async (error) => {
      await alertAboutFailedSale(tenantId, error);
      throw error;
    });

    // The stored answer is only a summary if the server stopped right after saving.
    const savedSaleId = result.body && !result.body.items ? result.body.id : null;
    const receipt = savedSaleId
      ? await getSaleReceiptDetailDto(tenantId, savedSaleId, session)
      : result.body;
    return NextResponse.json(receipt, { status: result.statusCode });
  });
}
