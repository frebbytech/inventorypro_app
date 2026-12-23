import "server-only";
import type { Knex } from "knex";
import { recordAudit } from "@/lib/audit";
import { HttpStatusError } from "@/lib/mobile-error";
import { parseSaleDetails } from "@/lib/sale-details";
import { requireStorePermission } from "@/lib/store-permissions";
import { insertSyncEvent, type SyncEventRecord } from "@/lib/sync-bus";
import { generateId } from "@/utils/generator";

export type SaleReversal = "refunded" | "cancelled";

/**
 * Refund or cancel a whole sale inside the caller's transaction. The sale keeps its
 * items and total, and a row in `refunds` says who undid it, when and why.
 */
export async function reverseSale(
  trx: Knex.Transaction,
  input: {
    tenantId: string;
    saleId: string;
    kind: SaleReversal;
    reason: string;
    /** False when the goods came back damaged or not at all. */
    restock: boolean;
    actor: { id: string; username: string; role?: string };
  },
): Promise<SyncEventRecord[]> {
  const { tenantId, saleId, kind, actor } = input;
  await requireStorePermission(trx, tenantId, actor.role, "canRefund");

  const sale = await trx("sales").where({ id: saleId, tenant_id: tenantId }).first();
  if (!sale) throw new HttpStatusError("Sale not found.", 404);
  const details = parseSaleDetails(sale.details);
  if (sale.reversal || sale.status === "failed" || details.refunded) {
    throw new HttpStatusError(
      `Sale has already been ${sale.reversal ?? "refunded"}.`,
      409,
    );
  }

  const nowIso = new Date().toISOString();
  const events: SyncEventRecord[] = [];

  await trx("refunds").insert({
    id: generateId(),
    tenant_id: tenantId,
    sale_id: saleId,
    kind,
    amount_pesewas: sale.total_amount_pesewas,
    reason: input.reason,
    restocked: input.restock ? 1 : 0,
    user_id: actor.id,
    user_name: actor.username,
    created_at: nowIso,
  });
  await trx("sales")
    .where({ id: saleId, tenant_id: tenantId })
    .update({
      status: "failed",
      reversal: kind,
      // Phones and older versions of the app read the refund from here.
      details: JSON.stringify({
        ...details,
        refunded: true,
        refundReason: input.reason,
        refundedAt: nowIso,
        refundedBy: actor.username,
      }),
      updated_at: nowIso,
    });

  if (input.restock) {
    const items = await trx("sale_items")
      .where({ sales_id: saleId, tenant_id: tenantId })
      .select("product_id", "quantity");
    for (const item of items) {
      const quantity = Math.trunc(Number(item.quantity ?? 0));
      if (quantity <= 0) continue;
      const updated = await trx("products")
        .where({ id: item.product_id, tenant_id: tenantId })
        .update({
          stock_quantity: trx.raw("stock_quantity + ?", [quantity]),
          version: trx.raw("COALESCE(version, 1) + 1"),
          updated_at: nowIso,
        });
      if (updated !== 1) continue;

      const product = await trx("products")
        .where({ id: item.product_id, tenant_id: tenantId })
        .first("stock_quantity", "version");
      events.push(
        await insertSyncEvent(trx, {
          tenantId,
          entityType: "product",
          entityId: String(item.product_id),
          action: "stock_delta",
          payload: {
            delta: quantity,
            stock_quantity: Number(product.stock_quantity),
            version: Number(product.version ?? 1),
          },
          actorUserId: actor.id,
        }),
      );
    }
  }

  await recordAudit(trx, {
    tenantId,
    userId: actor.id,
    entityType: "sale",
    entityId: saleId,
    action: "cancel",
    oldValues: { status: sale.status, total_amount: sale.total_amount },
    newValues: { status: kind, reason: input.reason, restocked: input.restock },
  });
  events.push(
    await insertSyncEvent(trx, {
      tenantId,
      entityType: "sale",
      entityId: saleId,
      action: "upsert",
      payload: { refunded: true },
      actorUserId: actor.id,
    }),
  );
  return events;
}
