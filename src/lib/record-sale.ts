import "server-only";
import type { Knex } from "knex";
import { currencyFormatter } from "@/config/formatter";
import { toCedis, toPesewas } from "@/lib/money";
import { HttpStatusError } from "@/lib/mobile-error";
import { insertSyncEvent, type SyncEventRecord } from "@/lib/sync-bus";
import { generateId } from "@/utils/generator";
import { recordAudit } from "@/lib/audit";

const PAYMENT_MODES = ["cash", "momo", "bank", "cheque"] as const;
export type SalePaymentMode = (typeof PAYMENT_MODES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const PHONE_CLOCK_LEEWAY_MS = 10 * 60 * 1000;

export interface SaleLine {
  productId: string;
  quantity: number;
  /** The price the seller saw. Left out by older phone apps. */
  unitPrice?: number;
}

/** What a phone wrote down for a sale it made without a connection. */
export interface OfflineSaleRecord {
  soldAt: string;
  taxRate?: number;
}

export interface RecordSaleInput {
  tenantId: string;
  cashierId: string;
  /** Who caused the save. Differs from the cashier when an admin applies a held sale. */
  actorUserId: string;
  saleId?: string;
  receiptNumber?: string;
  customerName: string;
  customerPhone?: string;
  lines: SaleLine[];
  paymentMode: SalePaymentMode;
  discountAmount?: number;
  /** As a fraction: 0.01 is 1%. */
  taxRate?: number;
  notes?: string;
  /** The largest discount this seller may give, as a percentage of the subtotal. */
  discountLimitPercent?: number;
  offline?: OfflineSaleRecord;
  extraDetails?: Record<string, unknown>;
}

export interface SoldProduct {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  remainingStock: number;
  lowStockThreshold: number | null;
}

export interface RecordedSale {
  saleId: string;
  receiptNumber: string;
  customerId: string;
  totalAmount: number;
  products: SoldProduct[];
  events: SyncEventRecord[];
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readPositiveAmount(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

export function isClientId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(value);
}

/**
 * An ID that the phone made for a new record, so that later changes made offline
 * can refer to it. Older phone apps send none, and the server makes one.
 */
export function readClientId(value: unknown, prefix?: string): string {
  const id = readText(value);
  if (!id) return generateId(prefix);
  if (!isClientId(id)) {
    throw new HttpStatusError("This record has an invalid ID.", 400);
  }
  return id;
}

/** Read a sale sent by the phone, now or from its queue of offline sales. */
export function readPhoneSale(
  body: Record<string, unknown>,
  storeTaxRate: number,
): Omit<RecordSaleInput, "tenantId" | "cashierId" | "actorUserId"> {
  const rawLines = Array.isArray(body.items) ? body.items : [];
  if (rawLines.length === 0) {
    throw new HttpStatusError(
      "At least one cart item is required to complete a sale.",
      400,
    );
  }
  const lines = rawLines.map((item): SaleLine => {
    const productId = readText(item?.productId);
    const quantity = Math.trunc(Number(item?.quantity ?? 0));
    if (!productId || !Number.isFinite(quantity) || quantity <= 0) {
      throw new HttpStatusError("Invalid item quantity in sale.", 400);
    }
    return { productId, quantity, unitPrice: readPositiveAmount(item?.unitPrice) };
  });

  const receiptNumber = readText(body.receiptNo);
  if (receiptNumber && !/^[A-Z0-9-]{4,40}$/.test(receiptNumber)) {
    throw new HttpStatusError("This sale has an invalid receipt number.", 400);
  }

  const phoneTaxRate = readPositiveAmount(body.taxRate);
  const offline: OfflineSaleRecord | undefined =
    body.recordedOffline === true
      ? {
          soldAt: readText(body.saleDate),
          taxRate:
            phoneTaxRate !== undefined && phoneTaxRate <= 1
              ? phoneTaxRate
              : undefined,
        }
      : undefined;

  return {
    saleId: body.id ? readClientId(body.id) : undefined,
    receiptNumber: receiptNumber || undefined,
    customerName: readText(body.customerName) || "Walk-in Customer",
    customerPhone: body.customerPhone ? String(body.customerPhone).trim() : "",
    lines,
    paymentMode:
      PAYMENT_MODES.find((mode) => mode === body.paymentMode) ?? "cash",
    discountAmount: readPositiveAmount(body.discountAmount) ?? 0,
    taxRate: body.applyTax ? (offline?.taxRate ?? storeTaxRate) : 0,
    notes: body.notes ? String(body.notes).trim() : "",
    offline,
  };
}

/** The next free number in the store's own series. Call it inside the sale's transaction. */
export async function nextReceiptNumber(
  trx: Knex.Transaction,
  tenantId: string,
): Promise<string> {
  for (;;) {
    await trx("receipt_counters")
      .insert({ tenant_id: tenantId, last_number: 1 })
      .onConflict("tenant_id")
      .merge({ last_number: trx.raw("receipt_counters.last_number + 1") });
    const counter = await trx("receipt_counters")
      .where("tenant_id", tenantId)
      .first("last_number");
    const receiptNumber = `INVP-${String(counter.last_number).padStart(6, "0")}`;
    if (!(await isReceiptNumberUsed(trx, tenantId, receiptNumber))) {
      return receiptNumber;
    }
  }
}

async function isReceiptNumberUsed(
  trx: Knex.Transaction,
  tenantId: string,
  receiptNumber: string,
): Promise<boolean> {
  const sale = await trx("sales")
    .where({ tenant_id: tenantId, receipt_number: receiptNumber })
    .first("id");
  return Boolean(sale);
}

/** A phone clock that is clearly wrong must not move a sale to another year. */
function readSaleTime(offline: OfflineSaleRecord | undefined, now: Date): string {
  const soldAt = offline ? Date.parse(offline.soldAt) : NaN;
  const isPlausible =
    soldAt <= now.getTime() + PHONE_CLOCK_LEEWAY_MS &&
    soldAt >= now.getTime() - 365 * DAY_MS;
  return isPlausible ? new Date(soldAt).toISOString() : now.toISOString();
}

async function findOrCreateCustomer(
  trx: Knex.Transaction,
  input: RecordSaleInput,
  nowIso: string,
): Promise<{ id: string; created: boolean }> {
  const query = trx("customers")
    .where("tenant_id", input.tenantId)
    .whereRaw("LOWER(name) = ?", [input.customerName.toLowerCase()]);
  if (input.customerPhone) query.andWhere("phonenumber", input.customerPhone);
  const existing = await query.first("id");
  if (existing) return { id: String(existing.id), created: false };

  const id = generateId();
  await trx("customers").insert({
    id,
    tenant_id: input.tenantId,
    user_id: input.cashierId,
    name: input.customerName,
    phonenumber: input.customerPhone || null,
    created_at: nowIso,
    updated_at: nowIso,
  });
  return { id, created: true };
}

/** Tell the store's admins about an offline sale that would not be accepted online. */
async function askAdminsToCheckSale(
  trx: Knex.Transaction,
  input: RecordSaleInput,
  sale: { id: string; receiptNumber: string; remarks: string[] },
  nowIso: string,
): Promise<SyncEventRecord[]> {
  const admins = await trx("users")
    .where("tenant_id", input.tenantId)
    .whereIn("role", ["admin", "super_admin", "manager"])
    .select("id");
  const events: SyncEventRecord[] = [];
  for (const admin of admins) {
    const id = generateId();
    await trx("notifications").insert({
      id,
      tenant_id: input.tenantId,
      user_id: admin.id,
      type: "sale",
      title: `Check sale ${sale.receiptNumber}`,
      message: `This sale was made offline. ${sale.remarks.join(" ")}`,
      reference_type: "sale",
      reference_id: sale.id,
      is_read: 0,
      created_at: nowIso,
      updated_at: nowIso,
    });
    events.push(
      await insertSyncEvent(trx, {
        tenantId: input.tenantId,
        entityType: "notification",
        entityId: id,
        action: "upsert",
        payload: { userId: admin.id, user_id: admin.id },
        actorUserId: input.actorUserId,
      }),
    );
  }
  return events;
}

/**
 * Save a sale and take its items out of stock, inside the caller's transaction.
 *
 * Prices come from the store. A seller who saw another price is told before
 * anything is saved. An offline sale has already been paid for, so it keeps the
 * price and discount on the customer's receipt, and the admins are told about it.
 */
export async function recordSale(
  trx: Knex.Transaction,
  input: RecordSaleInput,
): Promise<RecordedSale> {
  const { tenantId, actorUserId } = input;
  const now = new Date();
  const nowIso = now.toISOString();
  const saleTime = readSaleTime(input.offline, now);
  const saleId = input.saleId ?? generateId();
  const events: SyncEventRecord[] = [];

  if (input.saleId && (await trx("sales").where("id", saleId).first("id"))) {
    throw new HttpStatusError("This sale has already been recorded.", 409);
  }
  const receiptNumber =
    input.receiptNumber &&
    !(await isReceiptNumberUsed(trx, tenantId, input.receiptNumber))
      ? input.receiptNumber
      : await nextReceiptNumber(trx, tenantId);

  const customer = await findOrCreateCustomer(trx, input, nowIso);

  const products: SoldProduct[] = [];
  /** What an admin should look at, for a sale that was already made without a connection. */
  const remarks: string[] = [];
  // Sums are in pesewas.
  let subtotal = 0;

  for (const line of input.lines) {
    const affected = await trx("products")
      .where({ id: line.productId, tenant_id: tenantId })
      .andWhere("stock_quantity", ">=", line.quantity)
      .update({
        stock_quantity: trx.raw("stock_quantity - ?", [line.quantity]),
        version: trx.raw("COALESCE(version, 1) + 1"),
        updated_at: nowIso,
      });
    const product = await trx("products")
      .where({ id: line.productId, tenant_id: tenantId })
      .first("name", "unit_price", "stock_quantity", "low_stock_threshold", "version");
    if (!product) {
      throw new HttpStatusError("Product not found in store.", 404);
    }
    if (affected !== 1) {
      throw new HttpStatusError(
        `Insufficient stock for ${product.name}. Available: ${product.stock_quantity}, requested: ${line.quantity}.`,
        409,
      );
    }

    const storePrice = Number(product.unit_price ?? 0);
    const seenPrice = line.unitPrice ?? storePrice;
    if (toPesewas(seenPrice) !== toPesewas(storePrice)) {
      if (!input.offline) {
        throw new HttpStatusError(
          `The price of ${product.name} is now ${currencyFormatter(storePrice)}. Remove it from the cart and add it again.`,
          409,
        );
      }
      remarks.push(
        `${product.name}: sold at ${currencyFormatter(seenPrice)}, store price ${currencyFormatter(storePrice)}.`,
      );
    }
    subtotal += toPesewas(seenPrice) * line.quantity;

    const remainingStock = Number(product.stock_quantity ?? 0);
    products.push({
      id: line.productId,
      name: String(product.name),
      quantity: line.quantity,
      unitPrice: seenPrice,
      remainingStock,
      lowStockThreshold:
        product.low_stock_threshold == null
          ? null
          : Number(product.low_stock_threshold),
    });
    events.push(
      await insertSyncEvent(trx, {
        tenantId,
        entityType: "product",
        entityId: line.productId,
        action: "stock_delta",
        payload: {
          delta: -line.quantity,
          stock_quantity: remainingStock,
          version: Number(product.version ?? 1),
        },
        actorUserId,
      }),
    );
  }

  const discount = Math.min(
    subtotal,
    toPesewas(input.discountAmount ?? 0),
  );
  const discountLimit = input.discountLimitPercent ?? 100;
  if (discount * 100 > subtotal * discountLimit) {
    const problem = `The discount of ${currencyFormatter(toCedis(discount))} is above the ${discountLimit}% that cashiers can give.`;
    if (!input.offline) {
      throw new HttpStatusError(`${problem} Ask an admin to make this sale.`, 403);
    }
    remarks.push(problem);
  }
  const taxRate = input.taxRate ?? 0;
  const tax = Math.round((subtotal - discount) * taxRate);
  const total = subtotal - discount + tax;
  const totalAmount = toCedis(total);

  await trx("sales").insert({
    id: saleId,
    tenant_id: tenantId,
    customer_id: customer.id,
    user_id: input.cashierId,
    receipt_number: receiptNumber,
    date: saleTime,
    details: JSON.stringify({
      subtotal: toCedis(subtotal),
      taxRate,
      taxAmount: toCedis(tax),
      discountAmount: toCedis(discount),
      amountPaid: totalAmount,
      notes: input.notes ?? "",
      refunded: false,
      ...(input.offline ? { recordedOffline: true } : {}),
      ...(remarks.length > 0 ? { remarks } : {}),
      ...input.extraDetails,
    }),
    total_amount: totalAmount,
    total_amount_pesewas: total,
    payment_mode: input.paymentMode,
    status: "completed",
    created_at: nowIso,
    updated_at: nowIso,
  });
  await trx("sale_items").insert(
    products.map((product) => ({
      id: generateId(),
      tenant_id: tenantId,
      sales_id: saleId,
      product_id: product.id,
      quantity: product.quantity,
      unit_price: product.unitPrice,
      unit_price_pesewas: toPesewas(product.unitPrice),
      created_at: saleTime,
      updated_at: nowIso,
    })),
  );

  await recordAudit(trx, {
    tenantId,
    userId: actorUserId,
    entityType: "sale",
    entityId: saleId,
    action: "create",
    newValues: {
      receipt_number: receiptNumber,
      total_amount: totalAmount,
      discount_amount: toCedis(discount),
      payment_mode: input.paymentMode,
      item_count: products.length,
      ...(remarks.length > 0 ? { remarks } : {}),
    },
  });
  if (remarks.length > 0) {
    events.push(
      ...(await askAdminsToCheckSale(
        trx,
        input,
        { id: saleId, receiptNumber, remarks },
        nowIso,
      )),
    );
  }
  if (customer.created) {
    events.push(
      await insertSyncEvent(trx, {
        tenantId,
        entityType: "customer",
        entityId: customer.id,
        action: "upsert",
        actorUserId,
      }),
    );
  }
  events.push(
    await insertSyncEvent(trx, {
      tenantId,
      entityType: "sale",
      entityId: saleId,
      action: "upsert",
      payload: { receipt_number: receiptNumber, total_amount: totalAmount },
      actorUserId,
    }),
  );

  return {
    saleId,
    receiptNumber,
    customerId: customer.id,
    totalAmount,
    products,
    events,
  };
}
