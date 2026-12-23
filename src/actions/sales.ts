/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import db from "@/db/knex";
import {
  CartItem,
  EmployeeSale,
  InsertSales,
  PaymentInfo,
  PaymentMode,
  Result,
  SaleItem,
  SaleSummaryView,
} from "@/types/globals";
import { currencyFormatter } from "@/config/formatter";
import { getCurrentUser } from "./_actions";
import { checkRole } from "@/utils/roles";
import { revalidatePath } from "next/cache";
import { HttpStatusError } from "@/lib/mobile-error";
import { reverseSale } from "@/lib/reverse-sale";
import { createActivityLog } from "@/lib/activity-log";
import { createNotification } from "@/lib/notifications";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import {
  publishSyncEvent,
  runWithIdempotency,
} from "@/lib/sync-bus";
import { recordSale } from "@/lib/record-sale";
import { notifyAdminsOfMemberSale } from "@/lib/member-sale-alerts";

// ──────────────────────────────────────────────────────────────
// 1. Sale Items (tenant-scoped)
// ──────────────────────────────────────────────────────────────

export async function getProductSales(): Promise<Result<any[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const productSales = await db("v_sale_items_detail")
      .select("*")
      .where("tenant_id", tenantId)
      .orderBy("created_at", "desc");

    return Result.ok(productSales);
  } catch (error: any) {
    console.error("Failed to fetch product sales:", error);
    return Result.fail(error?.message || "Failed to fetch product sales");
  }
}

export async function getProductSale(id: string): Promise<Result<any>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const item = await db("v_sale_items_detail")
      .select("*")
      .where({ sale_item_id: id, tenant_id: tenantId })
      .first();

    if (!item) {
      return Result.fail("Sale item not found");
    }

    return Result.ok(item);
  } catch (error: any) {
    console.error("Failed to fetch sale item:", error);
    return Result.fail(error?.message || "Failed to fetch sale item");
  }
}

export async function getProductSaleBySaleID(
  saleId: string,
): Promise<Result<any[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const items = await db("v_sale_items_detail")
      .select("*")
      .where({ sale_id: saleId, tenant_id: tenantId })
      .orderBy("created_at", "desc");

    return Result.ok(items);
  } catch (error: any) {
    console.error("Failed to fetch sale items by sale:", error);
    return Result.fail(error?.message || "Failed to fetch sale items");
  }
}

// ──────────────────────────────────────────────────────────────
// 2. Create Sale (server-authoritative with atomic stock deltas)
// ──────────────────────────────────────────────────────────────

const PAYMENT_MODES: PaymentMode[] = ["cash", "momo", "bank", "cheque"];

/** Everything that follows a saved sale: alerts, logs and messages. */
async function announceSale(
  tenantId: string,
  currentUser: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>,
  receipt: PaymentInfo,
): Promise<void> {
  const { transactionId: salesId, totalAmount, paymentMode, customer } = receipt;
  const salesItems = receipt.products;

  // Low stock notifications
  for (const alert of receipt.lowStockAlerts ?? []) {
    try {
      await createNotification({
        user_id: currentUser.id,
        type: "product",
        title: `Low Stock: ${alert.name}`,
        message: `${alert.name} has reached ${alert.remainingStock} remaining items (Threshold: ${alert.threshold}).`,
        reference_type: "product_low_stock",
        reference_id: alert.id,
      });
    } catch (e) {
      console.error("Failed to create stock notification:", e);
    }
  }

  await createActivityLog({
    activity_type: "sale_created",
    title: `Sale to ${customer.name}`,
    description: `Sold ${salesItems.length} products worth ${currencyFormatter(
      totalAmount,
    )}`,
    metadata: {
      sale_id: salesId,
      total_amount: totalAmount,
    },
  });

  try {
    await createNotification({
      user_id: currentUser.id,
      type: "sale",
      title: `New Sale #${salesId.slice(0, 8)}`,
      message: `You sold ${salesItems.length} items to ${customer.name} for ${currencyFormatter(totalAmount)}.`,
      reference_type: "sale",
      reference_id: salesId,
    });
  } catch (notifError) {
    console.error("Failed to create notification for sale:", notifError);
  }

  await notifyAdminsOfMemberSale({
    tenantId,
    saleId: salesId,
    receiptNumber: receipt.receipt_number,
    totalAmount,
    itemCount: salesItems.reduce(
      (sum, item) => sum + item.quantity,
      0,
    ),
    paymentMode,
    customerName: customer.name,
    member: {
      id: currentUser.id,
      role: currentUser.role,
      fullname: currentUser.fullname,
      username: currentUser.username,
    },
  });
}

export async function createProductSales(
  sales: InsertSales,
  cartItems: CartItem[],
): Promise<Result<PaymentInfo>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    if (!sales.customer?.name) {
      return Result.fail("Customer name is required");
    }
    if (!cartItems || cartItems.length === 0) {
      return Result.fail("At least one product is required");
    }
    const paymentMode = sales.payment_mode || "cash";
    if (
      cartItems.some(
        (item) => !Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0,
      )
    ) {
      return Result.fail("Enter a whole quantity for each product");
    }
    if (!PAYMENT_MODES.includes(paymentMode)) {
      return Result.fail("Choose a valid payment method");
    }

    const lowStock = await db("settings")
      .select("stock_alert_threshold")
      .where("tenant_id", tenantId)
      .first();

    const threshold = Number(lowStock?.stock_alert_threshold ?? 5);
    const customer = sales.customer;

    const result = await runWithIdempotency<PaymentInfo>({
      tenantId,
      clientMutationId: sales.checkout_id,
      endpoint: "web:createProductSales",
      handler: async (claim) => {
        const { sale, receipt } = await db.transaction(async (trx) => {
          const sale = await recordSale(trx, {
            tenantId,
            cashierId: currentUser.id,
            actorUserId: currentUser.id,
            customerName: customer.name,
            customerPhone: customer.phonenumber,
            lines: cartItems.map((item) => ({
              productId: String(item.id),
              quantity: Number(item.quantity),
              unitPrice: Number(item.unit_price),
            })),
            paymentMode,
            notes: sales.details,
          });
          const lowStockAlerts = sale.products
            .filter((product) => product.remainingStock <= threshold)
            .map((product) => ({
              id: product.id,
              name: product.name,
              remainingStock: product.remainingStock,
              threshold,
            }));
          const receipt: PaymentInfo = {
            transactionId: sale.saleId,
            customer,
            receipt_number: sale.receiptNumber,
            date: new Date(),
            totalAmount: sale.totalAmount,
            amountPaid: sale.totalAmount,
            balance: 0,
            products: sale.products.map((product) => ({
              id: product.id,
              name: product.name,
              quantity: product.quantity,
              unit_price: product.unitPrice,
            })),
            paymentMode,
            lowStockAlerts: lowStockAlerts.length > 0 ? lowStockAlerts : undefined,
            qrcode: "",
            attendantName: currentUser.fullname || currentUser.username,
          };
          await claim(trx, { ...receipt });
          return { sale, receipt };
        });

        for (const evt of sale.events) {
          publishSyncEvent(evt);
        }
        await announceSale(tenantId, currentUser, receipt);
        return { body: receipt };
      },
    });

    revalidatePath("/sales");
    revalidatePath("/admin/sales");

    return Result.ok({ ...result.body, date: new Date(result.body.date) });
  } catch (error: any) {
    console.error("Failed to create sale:", error);
    return Result.fail(error?.message || "Failed to create sale");
  }
}

// ──────────────────────────────────────────────────────────────
// 3. Delete Sale (tenant-scoped)
// ──────────────────────────────────────────────────────────────

/** Undo a sale that should not count. The sale, its items and the reason stay on record. */
export async function reverseProductSale(input: {
  saleId: string;
  kind: "refunded" | "cancelled";
  reason: string;
  restock: boolean;
}): Promise<Result<{ success: true }>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const reason = String(input.reason ?? "").trim();
    if (!reason) return Result.fail("Enter a reason.");
    if (!["refunded", "cancelled"].includes(input.kind)) {
      return Result.fail("Choose to refund or cancel the sale.");
    }

    const events = await db.transaction((trx) =>
      reverseSale(trx, {
        tenantId: currentUser.tenant_id || DEFAULT_TENANT_ID,
        saleId: String(input.saleId),
        kind: input.kind,
        reason: reason.slice(0, 500),
        restock: Boolean(input.restock),
        actor: currentUser,
      }),
    );
    for (const event of events) publishSyncEvent(event);

    await createActivityLog({
      activity_type: `sale_${input.kind}`,
      title: `Sale ${input.saleId} ${input.kind}`,
      description: reason,
      metadata: { sale_id: input.saleId },
    }).catch((error) => console.error("Failed to log the refund:", error));

    revalidatePath("/sales");
    revalidatePath("/admin/sales");
    return Result.ok({ success: true });
  } catch (error: any) {
    if (!(error instanceof HttpStatusError)) {
      console.error("Failed to refund or cancel sale:", error);
      return Result.fail("The sale could not be changed. Try again.");
    }
    return Result.fail(error.message);
  }
}

// ──────────────────────────────────────────────────────────────
// 4. Customer Sales (tenant-scoped)
// ──────────────────────────────────────────────────────────────

export async function getCustomerSales(): Promise<Result<any[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const sales = await db("v_sale_summary")
      .select("*")
      .where("tenant_id", tenantId)
      .orderBy("sale_date", "desc");

    return Result.ok(sales);
  } catch (error: any) {
    console.error("Failed to fetch customer sales:", error);
    return Result.fail(error?.message || "Failed to fetch customer sales");
  }
}

export async function getSalesSummary(): Promise<Result<SaleSummaryView[]>> {
  const currentUser = await getCurrentUser();
  if (!currentUser?.id) return Result.fail("Unauthorized");
  const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

  const isAdmin = await checkRole("admin");

  try {
    const query = db("v_sale_summary")
      .select("*")
      .where("tenant_id", tenantId)
      .andWhere("status", "completed")
      .orderBy("sale_date", "desc");

    if (!isAdmin) {
      query.andWhere("user_id", currentUser.id);
    }

    const sales = await query;
    return Result.ok(sales);
  } catch (error: any) {
    console.error("Failed to fetch sales summary:", error);
    return Result.fail(error?.message || "Failed to fetch sales summary");
  }
}

export async function getCustomerSale(id: string): Promise<Result<any>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const sale = await db("v_sale_summary")
      .select("*")
      .where({ sale_id: id, tenant_id: tenantId })
      .first();

    if (!sale) {
      return Result.fail("Sale not found");
    }

    return Result.ok(sale);
  } catch (error: any) {
    console.error("Failed to fetch customer sale:", error);
    return Result.fail(error?.message || "Failed to fetch customer sale");
  }
}

export async function getCustomerSaleByCustomerID(
  customerId: string,
): Promise<Result<any[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const sales = await db("v_sale_summary")
      .select("*")
      .where({ customer_id: customerId, tenant_id: tenantId })
      .orderBy("sale_date", "desc");

    return Result.ok(sales);
  } catch (error: any) {
    console.error("Failed to fetch sales for customer:", error);
    return Result.fail(error?.message || "Failed to fetch customer sales");
  }
}

export async function getEmployeeSales(
  id: string,
): Promise<Result<EmployeeSale[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const sales = await db("v_sale_summary")
      .select("*")
      .where({ user_id: id, tenant_id: tenantId })
      .orderBy("sale_date", "desc");

    return Result.ok(sales);
  } catch (error: any) {
    console.error("Failed to fetch employee sales:", error);
    return Result.fail(error?.message || "Failed to fetch employee sales");
  }
}

export async function getSalesItemsBySalesId(
  id: string,
): Promise<Result<SaleItem[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const item = await db("v_sale_items_detail")
      .select("*")
      .where({ sale_id: id, tenant_id: tenantId });

    if (!item) {
      return Result.fail("Sale items not found");
    }

    return Result.ok(item);
  } catch (error: any) {
    console.error("Failed to fetch sale item:", error);
    return Result.fail(error?.message || "Failed to fetch sale item");
  }
}
