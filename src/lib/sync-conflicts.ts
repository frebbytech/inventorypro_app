/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import type { Knex } from "knex";
import db from "@/db/knex";
import {
  getTenantStoreProfile,
  HttpStatusError,
  resolveDefaultSupplierIdForTenant,
} from "@/lib/mobile-api";
import {
  insertSyncEvent,
  publishSyncEvent,
  type SyncEventRecord,
} from "@/lib/sync-bus";
import { ensureMultiTenantSchema } from "@/lib/tenant";
import type {
  ResolveSyncConflictResult,
  SyncConflictItem,
  SyncConflictStatus,
  SyncConflictStockPreviewItem,
} from "@/types/sync-conflicts";
import { generateId } from "@/utils/generator";

export function parseConflictPayload(raw: unknown): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, any>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, any>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function formatOperationLabel(entityType: string, operation: string): string {
  const key = `${entityType}:${operation}`;
  switch (key) {
    case "sale:create":
      return "Record Offline Sale";
    case "sale:refund":
      return "Refund Sale";
    case "product:stock_adjust":
      return "Adjust Product Stock";
    case "product:restock":
      return "Record Restock";
    case "product:create":
      return "Add Product";
    case "product:update":
      return "Update Product";
    case "product:bulk_create":
      return "Bulk Import Products";
    case "category:create":
      return "Create Category";
    case "category:update":
      return "Update Category";
    case "customer:create":
      return "Add Customer";
    case "customer:update":
      return "Update Customer";
    case "supplier:create":
      return "Add Supplier";
    case "supplier:update":
      return "Update Supplier";
    case "supplier_transaction:create":
      return "Supplier Delivery";
    case "supplier_transaction:pay_balance":
      return "Pay Supplier Balance";
    default:
      return `${operation || "Sync"} ${entityType || "Record"}`
        .replace(/_/g, " ")
        .replace(/\b\w/g, (m) => m.toUpperCase());
  }
}

function extractProductIdFromConflict(
  endpoint: string,
  payload: Record<string, any>,
): string | null {
  if (typeof payload.productId === "string" && payload.productId.trim()) {
    return payload.productId.trim();
  }
  const stockMatch = /\/api\/mobile\/v1\/products\/([^/?#]+)\/stock/i.exec(
    endpoint,
  );
  if (stockMatch?.[1]) {
    return decodeURIComponent(stockMatch[1]);
  }
  const prodMatch = /\/api\/mobile\/v1\/products\/([^/?#]+)$/i.exec(endpoint);
  if (prodMatch?.[1] && prodMatch[1] !== "bulk") {
    return decodeURIComponent(prodMatch[1]);
  }
  return null;
}

function extractEntityIdFromEndpoint(
  endpoint: string,
  resource: "customers" | "suppliers" | "products",
): string | null {
  const regex = new RegExp(`/api/mobile/v1/${resource}/([^/?#]+)$`, "i");
  const m = regex.exec(endpoint.trim());
  if (!m?.[1]) return null;
  const val = decodeURIComponent(m[1]);
  if (val === "bulk" || val === "barcode") return null;
  return val;
}

function collectReferencedProductIds(
  rows: Array<{ entity_type: string; operation: string; endpoint: string; payload_json: string }>,
): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    const payload = parseConflictPayload(row.payload_json);
    if (row.entity_type === "sale" && row.operation === "create") {
      const items = Array.isArray(payload.items) ? payload.items : [];
      for (const item of items) {
        if (item && typeof item.productId === "string" && item.productId.trim()) {
          ids.add(item.productId.trim());
        }
      }
    } else if (row.entity_type === "product") {
      const pid = extractProductIdFromConflict(row.endpoint, payload);
      if (pid) ids.add(pid);
    }
  }
  return Array.from(ids);
}

function evaluateForceApplySupport(
  entityType: string,
  operation: string,
  endpoint: string,
  payload: Record<string, any>,
  stockPreview: SyncConflictStockPreviewItem[],
): { canForceApply: boolean; blockedReason: string | null } {
  const key = `${entityType}:${operation}`;

  if (key === "sale:create") {
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (items.length === 0) {
      return {
        canForceApply: false,
        blockedReason: "This queued sale has no line items and must be discarded.",
      };
    }
    const missing = stockPreview.find((p) => p.missingProduct);
    if (missing) {
      return {
        canForceApply: false,
        blockedReason:
          "One or more products in this offline sale no longer exist in the catalog. Discard this conflict instead.",
      };
    }
    return { canForceApply: true, blockedReason: null };
  }

  if (key === "product:stock_adjust") {
    const pid = extractProductIdFromConflict(endpoint, payload);
    if (!pid) {
      return {
        canForceApply: false,
        blockedReason: "Missing target product identifier for stock adjustment.",
      };
    }
    const missing = stockPreview.find((p) => p.missingProduct);
    if (missing) {
      return {
        canForceApply: false,
        blockedReason:
          "The target product no longer exists in the store catalog. Discard this conflict instead.",
      };
    }
    if (
      typeof payload.delta !== "number" &&
      typeof payload.setQuantity !== "number"
    ) {
      return {
        canForceApply: false,
        blockedReason: "Adjustment payload has no valid delta or target quantity.",
      };
    }
    return { canForceApply: true, blockedReason: null };
  }

  if (key === "product:restock") {
    const pid = extractProductIdFromConflict(endpoint, payload);
    const qty = Math.trunc(Number(payload.quantity ?? 0));
    if (!pid || !Number.isFinite(qty) || qty <= 0) {
      return {
        canForceApply: false,
        blockedReason: "Restock payload is missing a valid product or positive quantity.",
      };
    }
    const missing = stockPreview.find((p) => p.missingProduct);
    if (missing) {
      return {
        canForceApply: false,
        blockedReason:
          "The target product no longer exists in the catalog. Discard this conflict instead.",
      };
    }
    return { canForceApply: true, blockedReason: null };
  }

  if (key === "product:update") {
    const pid = extractEntityIdFromEndpoint(endpoint, "products");
    if (!pid) {
      return {
        canForceApply: false,
        blockedReason: "Missing target product ID for update.",
      };
    }
    const missing = stockPreview.find((p) => p.missingProduct);
    if (missing) {
      return {
        canForceApply: false,
        blockedReason:
          "The product was deleted in the cloud store. Discard this conflict instead.",
      };
    }
    return { canForceApply: true, blockedReason: null };
  }

  if (key === "customer:update" || key === "supplier:update") {
    return { canForceApply: true, blockedReason: null };
  }

  if (key === "sale:refund") {
    return {
      canForceApply: false,
      blockedReason:
        "This sale is already refunded or settled in the cloud. Discard this conflict so the mobile device syncs the latest receipt status.",
    };
  }

  if (key === "supplier_transaction:pay_balance") {
    return {
      canForceApply: false,
      blockedReason:
        "This supplier transaction balance is already settled. Discard this conflict to avoid duplicate payments.",
    };
  }

  if (key === "category:create" || key === "category:update") {
    return {
      canForceApply: false,
      blockedReason:
        "A category with this name already exists in your catalog. Discard this conflict to keep the existing cloud category.",
    };
  }

  return {
    canForceApply: false,
    blockedReason:
      "This conflict cannot be safely force-applied automatically. Discard it so the mobile device pulls the authoritative cloud state.",
  };
}

function buildConflictDto(
  row: any,
  productMap: Map<string, { id: string; name: string; stock_quantity: number; unit_price: number }>,
  currency: string,
): SyncConflictItem {
  const payload = parseConflictPayload(row.payload_json);
  const entityType = String(row.entity_type || "unknown");
  const operation = String(row.operation || "sync");
  const endpoint = String(row.endpoint || "");
  const stockPreview: SyncConflictStockPreviewItem[] = [];

  if (entityType === "sale" && operation === "create") {
    const items = Array.isArray(payload.items) ? payload.items : [];
    const qtyByProduct = new Map<string, number>();
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const pid = String(item.productId || "").trim();
      const qty = Math.max(0, Math.trunc(Number(item.quantity ?? 0)));
      if (!pid || qty <= 0) continue;
      qtyByProduct.set(pid, (qtyByProduct.get(pid) ?? 0) + qty);
    }

    for (const [pid, requestedQty] of qtyByProduct.entries()) {
      const prod = productMap.get(pid);
      const currentStock = prod ? Math.max(0, Number(prod.stock_quantity ?? 0)) : 0;
      const deficitQty = prod ? Math.max(0, requestedQty - currentStock) : requestedQty;
      stockPreview.push({
        productId: pid,
        productName: prod?.name || `Deleted Product (${pid.slice(0, 6)})`,
        requestedQty,
        currentStock,
        deficitQty,
        unitPrice: prod ? Number(prod.unit_price ?? 0) : 0,
        missingProduct: !prod,
      });
    }
  } else if (
    entityType === "product" &&
    (operation === "stock_adjust" || operation === "restock" || operation === "update")
  ) {
    const pid = extractProductIdFromConflict(endpoint, payload);
    if (pid) {
      const prod = productMap.get(pid);
      const currentStock = prod ? Math.max(0, Number(prod.stock_quantity ?? 0)) : 0;
      let requestedQty = 0;
      let deficitQty = 0;
      if (operation === "stock_adjust" && typeof payload.delta === "number" && payload.delta < 0) {
        requestedQty = Math.abs(Math.trunc(payload.delta));
        deficitQty = prod ? Math.max(0, requestedQty - currentStock) : requestedQty;
      } else if (operation === "restock") {
        requestedQty = Math.max(0, Math.trunc(Number(payload.quantity ?? 0)));
      }
      stockPreview.push({
        productId: pid,
        productName: prod?.name || String(payload.name || `Product (${pid.slice(0, 6)})`),
        requestedQty,
        currentStock,
        deficitQty,
        unitPrice: prod ? Number(prod.unit_price ?? 0) : 0,
        missingProduct: !prod,
      });
    }
  }

  const totalDeficitUnits = stockPreview.reduce(
    (sum, item) => sum + item.deficitQty,
    0,
  );

  const estimatedTotal =
    entityType === "sale" && operation === "create" && stockPreview.length > 0
      ? Math.max(
          0,
          stockPreview.reduce(
            (sum, item) => sum + item.requestedQty * item.unitPrice,
            0,
          ) - Math.max(0, Number(payload.discountAmount ?? 0) || 0),
        )
      : null;

  const { canForceApply, blockedReason } = evaluateForceApplySupport(
    entityType,
    operation,
    endpoint,
    payload,
    stockPreview,
  );

  const reporterFullName =
    [row.reporter_firstname, row.reporter_lastname].filter(Boolean).join(" ").trim() ||
    String(row.reporter_username || "") ||
    "Mobile Staff";
  const resolverFullName = row.resolved_by_user_id
    ? [row.resolver_firstname, row.resolver_lastname].filter(Boolean).join(" ").trim() ||
      String(row.resolver_username || "") ||
      "Admin"
    : null;

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    clientMutationId: String(row.client_mutation_id),
    reportedByUserId: row.reported_by_user_id ? String(row.reported_by_user_id) : null,
    reportedByName: reporterFullName,
    entityType,
    operation,
    operationLabel: formatOperationLabel(entityType, operation),
    endpoint,
    method: String(row.method || "POST"),
    payload,
    payloadJson: String(row.payload_json || "{}"),
    conflictReason: String(row.conflict_reason || "Sync conflict"),
    httpStatus: Number(row.http_status ?? 409),
    status: (row.status === "applied" || row.status === "discarded"
      ? row.status
      : "open") as SyncConflictStatus,
    resolvedByUserId: row.resolved_by_user_id ? String(row.resolved_by_user_id) : null,
    resolvedByName: resolverFullName,
    resolutionNote: row.resolution_note ? String(row.resolution_note) : null,
    resolvedSaleId: row.resolved_sale_id ? String(row.resolved_sale_id) : null,
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || row.created_at || new Date().toISOString()),
    currency,
    estimatedTotal,
    customerName:
      typeof payload.customerName === "string" && payload.customerName.trim()
        ? payload.customerName.trim()
        : null,
    paymentMode:
      typeof payload.paymentMode === "string" && payload.paymentMode.trim()
        ? payload.paymentMode.trim()
        : null,
    stockPreview,
    totalDeficitUnits,
    canForceApply,
    forceApplyBlockedReason: blockedReason,
  };
}

async function fetchHydratedConflictById(
  tenantId: string,
  conflictId: string,
): Promise<SyncConflictItem | null> {
  const row = await db("sync_conflicts as sc")
    .leftJoin("users as ru", "sc.reported_by_user_id", "ru.id")
    .leftJoin("users as au", "sc.resolved_by_user_id", "au.id")
    .where({ "sc.id": conflictId, "sc.tenant_id": tenantId })
    .select(
      "sc.*",
      "ru.username as reporter_username",
      "ru.firstname as reporter_firstname",
      "ru.lastname as reporter_lastname",
      "au.username as resolver_username",
      "au.firstname as resolver_firstname",
      "au.lastname as resolver_lastname",
    )
    .first();

  if (!row) return null;

  const productIds = collectReferencedProductIds([row]);
  const [productRows, storeProfile] = await Promise.all([
    productIds.length > 0
      ? db("products")
          .where("tenant_id", tenantId)
          .whereIn("id", productIds)
          .select("id", "name", "stock_quantity", "unit_price")
      : Promise.resolve([]),
    getTenantStoreProfile(tenantId).catch(() => null),
  ]);

  const productMap = new Map<
    string,
    { id: string; name: string; stock_quantity: number; unit_price: number }
  >();
  for (const p of productRows) {
    productMap.set(String(p.id), {
      id: String(p.id),
      name: String(p.name || "Product"),
      stock_quantity: Number(p.stock_quantity ?? 0),
      unit_price: Number(p.unit_price ?? 0),
    });
  }

  return buildConflictDto(row, productMap, storeProfile?.currency || "GHS");
}

export async function listTenantSyncConflicts(opts: {
  tenantId: string;
  status?: SyncConflictStatus | "all";
  limit?: number;
}): Promise<{
  conflicts: SyncConflictItem[];
  openCount: number;
  appliedCount: number;
  discardedCount: number;
}> {
  await ensureMultiTenantSchema();

  const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
  const [countRows, rows, storeProfile] = await Promise.all([
    db("sync_conflicts")
      .where("tenant_id", opts.tenantId)
      .groupBy("status")
      .select("status", db.raw("COUNT(*) as cnt")),
    (() => {
      let query = db("sync_conflicts as sc")
        .leftJoin("users as ru", "sc.reported_by_user_id", "ru.id")
        .leftJoin("users as au", "sc.resolved_by_user_id", "au.id")
        .where("sc.tenant_id", opts.tenantId)
        .select(
          "sc.*",
          "ru.username as reporter_username",
          "ru.firstname as reporter_firstname",
          "ru.lastname as reporter_lastname",
          "au.username as resolver_username",
          "au.firstname as resolver_firstname",
          "au.lastname as resolver_lastname",
        )
        .orderByRaw("CASE WHEN sc.status = 'open' THEN 0 ELSE 1 END")
        .orderBy("sc.updated_at", "desc")
        .limit(limit);
      if (opts.status && opts.status !== "all") {
        query = query.where("sc.status", opts.status);
      }
      return query;
    })(),
    getTenantStoreProfile(opts.tenantId).catch(() => null),
  ]);

  let openCount = 0;
  let appliedCount = 0;
  let discardedCount = 0;
  for (const c of countRows) {
    const cnt = Number(c.cnt ?? 0);
    if (c.status === "open") openCount = cnt;
    else if (c.status === "applied") appliedCount = cnt;
    else if (c.status === "discarded") discardedCount = cnt;
  }

  const productIds = collectReferencedProductIds(rows);
  const productRows =
    productIds.length > 0
      ? await db("products")
          .where("tenant_id", opts.tenantId)
          .whereIn("id", productIds)
          .select("id", "name", "stock_quantity", "unit_price")
      : [];

  const productMap = new Map<
    string,
    { id: string; name: string; stock_quantity: number; unit_price: number }
  >();
  for (const p of productRows) {
    productMap.set(String(p.id), {
      id: String(p.id),
      name: String(p.name || "Product"),
      stock_quantity: Number(p.stock_quantity ?? 0),
      unit_price: Number(p.unit_price ?? 0),
    });
  }

  const currency = storeProfile?.currency || "GHS";
  return {
    conflicts: rows.map((row: any) => buildConflictDto(row, productMap, currency)),
    openCount,
    appliedCount,
    discardedCount,
  };
}

export async function getOpenSyncConflictCount(tenantId: string): Promise<number> {
  await ensureMultiTenantSchema();
  const row = await db("sync_conflicts")
    .where({ tenant_id: tenantId, status: "open" })
    .count("* as cnt")
    .first()
    .catch(() => null);
  return Number(row?.cnt ?? 0);
}

export async function upsertReportedSyncConflict(input: {
  tenantId: string;
  reportedByUserId: string;
  clientMutationId: string;
  entityType: string;
  operation: string;
  endpoint: string;
  method?: string;
  payloadJson: string;
  conflictReason: string;
  httpStatus?: number;
}): Promise<{
  id: string;
  clientMutationId: string;
  status: SyncConflictStatus;
  alreadyResolved: boolean;
}> {
  await ensureMultiTenantSchema();

  const clientMutationId = input.clientMutationId.trim();
  if (!clientMutationId) {
    throw new HttpStatusError("clientMutationId is required.", 400);
  }

  const nowIso = new Date().toISOString();
  const safePayloadJson =
    typeof input.payloadJson === "string" && input.payloadJson.trim()
      ? input.payloadJson
      : "{}";
  const httpStatus = Number.isFinite(input.httpStatus)
    ? Math.trunc(Number(input.httpStatus))
    : 409;

  const existing = await db("sync_conflicts")
    .where({ tenant_id: input.tenantId, client_mutation_id: clientMutationId })
    .first("id", "status");

  if (existing) {
    const status = String(existing.status || "open") as SyncConflictStatus;
    if (status === "applied" || status === "discarded") {
      return {
        id: String(existing.id),
        clientMutationId,
        status,
        alreadyResolved: true,
      };
    }

    await db("sync_conflicts")
      .where({ id: existing.id, tenant_id: input.tenantId })
      .update({
        conflict_reason: input.conflictReason.trim() || "Sync conflict",
        http_status: httpStatus,
        payload_json: safePayloadJson,
        reported_by_user_id: input.reportedByUserId,
        updated_at: nowIso,
      });

    return {
      id: String(existing.id),
      clientMutationId,
      status: "open",
      alreadyResolved: false,
    };
  }

  // Also check idempotency_keys in case the mutation actually succeeded on a previous request
  const idemp = await db("idempotency_keys")
    .where({ tenant_id: input.tenantId, client_mutation_id: clientMutationId })
    .first("id");
  if (idemp) {
    return {
      id: String(idemp.id),
      clientMutationId,
      status: "applied",
      alreadyResolved: true,
    };
  }

  const id = generateId("conf");
  await db("sync_conflicts")
    .insert({
      id,
      tenant_id: input.tenantId,
      client_mutation_id: clientMutationId,
      reported_by_user_id: input.reportedByUserId,
      entity_type: input.entityType.trim() || "unknown",
      operation: input.operation.trim() || "sync",
      endpoint: input.endpoint.trim() || "/api/mobile/v1",
      method: (input.method || "POST").trim().toUpperCase(),
      payload_json: safePayloadJson,
      conflict_reason: input.conflictReason.trim() || "Sync conflict",
      http_status: httpStatus,
      status: "open",
      created_at: nowIso,
      updated_at: nowIso,
    })
    .onConflict(["tenant_id", "client_mutation_id"])
    .ignore();

  const created = await db("sync_conflicts")
    .where({ tenant_id: input.tenantId, client_mutation_id: clientMutationId })
    .first("id", "status");

  const finalStatus = String(created?.status || "open") as SyncConflictStatus;
  return {
    id: String(created?.id || id),
    clientMutationId,
    status: finalStatus,
    alreadyResolved: finalStatus !== "open",
  };
}

export async function reconcileConflictMutationsForMobile(opts: {
  tenantId: string;
  mutationIds: string[];
}): Promise<
  Array<{
    clientMutationId: string;
    status: SyncConflictStatus;
    resolvedSaleId: string | null;
    resolvedAt: string | null;
  }>
> {
  await ensureMultiTenantSchema();
  const cleanIds = Array.from(
    new Set(opts.mutationIds.map((m) => String(m || "").trim()).filter(Boolean)),
  ).slice(0, 100);
  if (cleanIds.length === 0) return [];

  const [conflictRows, idempRows] = await Promise.all([
    db("sync_conflicts")
      .where("tenant_id", opts.tenantId)
      .whereIn("client_mutation_id", cleanIds)
      .whereIn("status", ["applied", "discarded"])
      .select("client_mutation_id", "status", "resolved_sale_id", "resolved_at"),
    db("idempotency_keys")
      .where("tenant_id", opts.tenantId)
      .whereIn("client_mutation_id", cleanIds)
      .select("client_mutation_id", "created_at"),
  ]);

  const byId = new Map<
    string,
    {
      clientMutationId: string;
      status: SyncConflictStatus;
      resolvedSaleId: string | null;
      resolvedAt: string | null;
    }
  >();

  for (const r of conflictRows) {
    const mid = String(r.client_mutation_id);
    byId.set(mid, {
      clientMutationId: mid,
      status: r.status === "applied" ? "applied" : "discarded",
      resolvedSaleId: r.resolved_sale_id ? String(r.resolved_sale_id) : null,
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    });
  }

  for (const r of idempRows) {
    const mid = String(r.client_mutation_id);
    if (!byId.has(mid)) {
      byId.set(mid, {
        clientMutationId: mid,
        status: "applied",
        resolvedSaleId: null,
        resolvedAt: r.created_at ? String(r.created_at) : null,
      });
    }
  }

  return Array.from(byId.values());
}

export async function markConflictResolvedFromMobile(opts: {
  tenantId: string;
  userId: string;
  clientMutationIds: string[];
  resolution: "applied" | "discarded";
}): Promise<number> {
  await ensureMultiTenantSchema();
  const cleanIds = Array.from(
    new Set(
      opts.clientMutationIds.map((m) => String(m || "").trim()).filter(Boolean),
    ),
  ).slice(0, 100);
  if (cleanIds.length === 0) return 0;

  const nowIso = new Date().toISOString();
  const updated = await db("sync_conflicts")
    .where({ tenant_id: opts.tenantId, status: "open" })
    .whereIn("client_mutation_id", cleanIds)
    .update({
      status: opts.resolution,
      resolved_by_user_id: opts.userId,
      resolution_note:
        opts.resolution === "applied"
          ? "Succeeded on mobile retry"
          : "Discarded from mobile device",
      resolved_at: nowIso,
      updated_at: nowIso,
    });

  return Number(updated ?? 0);
}

async function resolveActorForSaleTx(
  trx: Knex.Transaction,
  tenantId: string,
  preferredUserId: string | null,
  fallbackAdminId: string,
): Promise<string> {
  if (preferredUserId) {
    const found = await trx("users")
      .where({ id: preferredUserId, tenant_id: tenantId })
      .first("id");
    if (found?.id) return String(found.id);
  }
  return fallbackAdminId;
}

export async function resolveSyncConflict(opts: {
  tenantId: string;
  conflictId: string;
  actorUserId: string;
  decision: "apply" | "discard";
  note?: string | null;
}): Promise<ResolveSyncConflictResult> {
  await ensureMultiTenantSchema();

  const nowIso = new Date().toISOString();
  const cleanNote = opts.note ? String(opts.note).trim() || null : null;
  const eventsToPublish: SyncEventRecord[] = [];
  let alreadyResolvedByReplay = false;
  let autoRestockedUnits = 0;
  let resolvedSaleId: string | null = null;

  const trx = await db.transaction();
  try {
    const conflict = await trx("sync_conflicts")
      .where({ id: opts.conflictId, tenant_id: opts.tenantId })
      .first();

    if (!conflict) {
      throw new HttpStatusError("Sync conflict was not found.", 404);
    }

    if (conflict.status !== "open") {
      throw new HttpStatusError(
        `This conflict has already been ${conflict.status}.`,
        409,
      );
    }

    const clientMutationId = String(conflict.client_mutation_id);

    if (opts.decision === "discard") {
      await trx("sync_conflicts")
        .where({ id: conflict.id, tenant_id: opts.tenantId, status: "open" })
        .update({
          status: "discarded",
          resolved_by_user_id: opts.actorUserId,
          resolution_note: cleanNote ?? "Discarded by store administrator",
          resolved_at: nowIso,
          updated_at: nowIso,
        });

      eventsToPublish.push(
        await insertSyncEvent(trx, {
          tenantId: opts.tenantId,
          entityType: "sync_conflict",
          entityId: String(conflict.id),
          action: "upsert",
          payload: {
            conflictId: String(conflict.id),
            clientMutationId,
            status: "discarded",
            entityType: String(conflict.entity_type),
            operation: String(conflict.operation),
            resolvedAt: nowIso,
          },
          actorUserId: opts.actorUserId,
        }),
      );
    } else {
      // Check idempotency ledger first to prevent double execution under concurrent mobile retry
      const existingIdemp = await trx("idempotency_keys")
        .where({
          tenant_id: opts.tenantId,
          client_mutation_id: clientMutationId,
        })
        .first();

      if (existingIdemp) {
        alreadyResolvedByReplay = true;
        try {
          const parsedResp = JSON.parse(String(existingIdemp.response_json || "{}"));
          if (
            conflict.entity_type === "sale" &&
            typeof parsedResp?.id === "string"
          ) {
            resolvedSaleId = parsedResp.id;
          }
        } catch {
          // ignore
        }

        await trx("sync_conflicts")
          .where({ id: conflict.id, tenant_id: opts.tenantId, status: "open" })
          .update({
            status: "applied",
            resolved_by_user_id: opts.actorUserId,
            resolution_note:
              cleanNote ?? "Confirmed already applied on cloud server",
            resolved_sale_id: resolvedSaleId,
            resolved_at: nowIso,
            updated_at: nowIso,
          });

        eventsToPublish.push(
          await insertSyncEvent(trx, {
            tenantId: opts.tenantId,
            entityType: "sync_conflict",
            entityId: String(conflict.id),
            action: "upsert",
            payload: {
              conflictId: String(conflict.id),
              clientMutationId,
              status: "applied",
              entityType: String(conflict.entity_type),
              operation: String(conflict.operation),
              resolvedSaleId,
              resolvedAt: nowIso,
            },
            actorUserId: opts.actorUserId,
          }),
        );
      } else {
        const payload = parseConflictPayload(conflict.payload_json);
        const key = `${conflict.entity_type}:${conflict.operation}`;

        if (key === "sale:create") {
          const rawItems = Array.isArray(payload.items) ? payload.items : [];
          if (rawItems.length === 0) {
            throw new HttpStatusError(
              "Offline sale has no valid items and cannot be force-applied.",
              400,
            );
          }

          // Aggregate requested units per productId so multi-line duplicates don't miscount deficit
          const requestedByProduct = new Map<string, number>();
          const orderedItems: Array<{ productId: string; quantity: number }> = [];
          for (const rawItem of rawItems) {
            const productId = String(rawItem?.productId ?? "").trim();
            const qty = Math.trunc(Number(rawItem?.quantity ?? 0));
            if (!productId || !Number.isFinite(qty) || qty <= 0) {
              throw new HttpStatusError(
                "Invalid item quantity in queued offline sale.",
                400,
              );
            }
            orderedItems.push({ productId, quantity: qty });
            requestedByProduct.set(
              productId,
              (requestedByProduct.get(productId) ?? 0) + qty,
            );
          }

          const settingsRow = await trx("settings")
            .where("tenant_id", opts.tenantId)
            .first("tax_rate");
          const taxRatePercent = Math.max(0, Number(settingsRow?.tax_rate ?? 0));
          const storeTaxRateDecimal = Number((taxRatePercent / 100).toFixed(4));

          // Step A: Verify products exist and auto-restock any stock deficit cleanly
          for (const [productId, totalRequestedQty] of requestedByProduct.entries()) {
            const prod = await trx("products")
              .where({ id: productId, tenant_id: opts.tenantId })
              .first("id", "name", "category_id", "stock_quantity");

            if (!prod) {
              throw new HttpStatusError(
                "Cannot force-apply: one or more products in this sale were deleted. Discard this conflict instead.",
                409,
              );
            }

            const currentStock = Math.max(0, Number(prod.stock_quantity ?? 0));
            const deficit = Math.max(0, totalRequestedQty - currentStock);

            if (deficit > 0) {
              autoRestockedUnits += deficit;
              const supplierId = await resolveDefaultSupplierIdForTenant(
                trx as any,
                opts.tenantId,
                opts.actorUserId,
              );
              const invId = generateId();
              await trx("inventory").insert({
                id: invId,
                tenant_id: opts.tenantId,
                user_id: opts.actorUserId,
                supplier_id: supplierId,
                product_category_id: prod.category_id,
                product_id: productId,
                quantity: deficit,
                restock_date: nowIso.slice(0, 10),
                created_at: nowIso,
                updated_at: nowIso,
              });

              await trx("products")
                .where({ id: productId, tenant_id: opts.tenantId })
                .update({
                  stock_quantity: db.raw("stock_quantity + ?", [deficit]),
                  version: db.raw("COALESCE(version, 1) + 1"),
                  updated_at: nowIso,
                });

              eventsToPublish.push(
                await insertSyncEvent(trx, {
                  tenantId: opts.tenantId,
                  entityType: "inventory",
                  entityId: invId,
                  action: "upsert",
                  actorUserId: opts.actorUserId,
                }),
              );
            }
          }

          // Step B: Resolve or create customer within tenant
          const customerName =
            String(payload.customerName || "Walk-in Customer").trim() ||
            "Walk-in Customer";
          const customerPhone = payload.customerPhone
            ? String(payload.customerPhone).trim()
            : "";
          const paymentMode = ["cash", "momo", "bank", "cheque"].includes(
            payload.paymentMode,
          )
            ? String(payload.paymentMode)
            : "cash";
          const discountInput = Math.max(0, Number(payload.discountAmount ?? 0) || 0);
          const applyTax = Boolean(payload.applyTax);
          const origNotes = payload.notes ? String(payload.notes).trim() : "";

          let existingCustQuery = trx("customers")
            .where("tenant_id", opts.tenantId)
            .whereRaw("LOWER(name) = ?", [customerName.toLowerCase()]);
          if (customerPhone) {
            existingCustQuery = existingCustQuery.andWhere(
              "phonenumber",
              customerPhone,
            );
          }
          const existingCust = await existingCustQuery.first("id");

          let customerId = "";
          let createdCust = false;
          if (existingCust?.id) {
            customerId = String(existingCust.id);
          } else {
            customerId = generateId();
            createdCust = true;
            await trx("customers").insert({
              id: customerId,
              tenant_id: opts.tenantId,
              user_id: opts.actorUserId,
              name: customerName,
              phonenumber: customerPhone || null,
              created_at: nowIso,
              updated_at: nowIso,
            });
          }

          // Step C: Deduct stock and compute server-authoritative sale totals
          const saleId = generateId();
          const receiptNo = `INVP-${Date.now().toString().slice(-8)}`;
          let subtotal = 0;
          const saleItemsRows: any[] = [];

          for (const item of orderedItems) {
            const affected = await trx("products")
              .where({ id: item.productId, tenant_id: opts.tenantId })
              .andWhere("stock_quantity", ">=", item.quantity)
              .update({
                stock_quantity: db.raw("stock_quantity - ?", [item.quantity]),
                version: db.raw("COALESCE(version, 1) + 1"),
                updated_at: nowIso,
              });

            if (affected !== 1) {
              throw new HttpStatusError(
                "Could not deduct product stock cleanly during force-apply.",
                409,
              );
            }

            const prod = await trx("products")
              .where({ id: item.productId, tenant_id: opts.tenantId })
              .first("id", "unit_price", "stock_quantity", "version");

            const unitPrice = Number(prod?.unit_price ?? 0);
            subtotal += item.quantity * unitPrice;

            saleItemsRows.push({
              id: generateId(),
              tenant_id: opts.tenantId,
              sales_id: saleId,
              product_id: item.productId,
              quantity: item.quantity,
              unit_price: unitPrice,
              created_at: nowIso,
              updated_at: nowIso,
            });

            eventsToPublish.push(
              await insertSyncEvent(trx, {
                tenantId: opts.tenantId,
                entityType: "product",
                entityId: item.productId,
                action: "stock_delta",
                payload: {
                  delta: -item.quantity,
                  stock_quantity: Number(prod?.stock_quantity ?? 0),
                  version: Number(prod?.version ?? 1),
                },
                actorUserId: opts.actorUserId,
              }),
            );
          }

          const discountAmount = Math.min(subtotal, discountInput);
          const taxableBase = Math.max(0, subtotal - discountAmount);
          const taxRate = applyTax ? storeTaxRateDecimal : 0;
          const taxAmount = applyTax
            ? Math.round(taxableBase * taxRate * 100) / 100
            : 0;
          const totalAmount = Math.round((taxableBase + taxAmount) * 100) / 100;

          const saleCashierId = await resolveActorForSaleTx(
            trx,
            opts.tenantId,
            conflict.reported_by_user_id ? String(conflict.reported_by_user_id) : null,
            opts.actorUserId,
          );

          await trx("sales").insert({
            id: saleId,
            tenant_id: opts.tenantId,
            customer_id: customerId,
            user_id: saleCashierId,
            receipt_number: receiptNo,
            date: nowIso,
            details: JSON.stringify({
              subtotal,
              taxRate,
              taxAmount,
              discountAmount,
              amountPaid: totalAmount,
              notes: origNotes,
              refunded: false,
              resolvedFromConflictId: String(conflict.id),
              autoRestockedUnits,
            }),
            total_amount: totalAmount,
            payment_mode: paymentMode,
            status: "completed",
            created_at: nowIso,
            updated_at: nowIso,
          });

          await trx("sale_items").insert(saleItemsRows);
          resolvedSaleId = saleId;

          await trx("idempotency_keys")
            .insert({
              id: generateId(),
              tenant_id: opts.tenantId,
              client_mutation_id: clientMutationId,
              endpoint: "POST:/api/mobile/v1/sales",
              status_code: 201,
              response_json: JSON.stringify({
                id: saleId,
                receiptNo,
                totalAmount,
              }),
              created_at: nowIso,
            })
            .onConflict(["tenant_id", "client_mutation_id"])
            .ignore();

          if (createdCust) {
            eventsToPublish.push(
              await insertSyncEvent(trx, {
                tenantId: opts.tenantId,
                entityType: "customer",
                entityId: customerId,
                action: "upsert",
                actorUserId: opts.actorUserId,
              }),
            );
          }

          eventsToPublish.push(
            await insertSyncEvent(trx, {
              tenantId: opts.tenantId,
              entityType: "sale",
              entityId: saleId,
              action: "upsert",
              payload: { receipt_number: receiptNo, total_amount: totalAmount },
              actorUserId: opts.actorUserId,
            }),
          );
        } else if (key === "product:stock_adjust") {
          const productId = extractProductIdFromConflict(
            String(conflict.endpoint || ""),
            payload,
          );
          if (!productId) {
            throw new HttpStatusError("Product ID missing on stock conflict.", 400);
          }

          const prod = await trx("products")
            .where({ id: productId, tenant_id: opts.tenantId })
            .first("id", "category_id", "stock_quantity");
          if (!prod) {
            throw new HttpStatusError(
              "Product no longer exists in store catalog. Discard this conflict instead.",
              409,
            );
          }

          let actualDelta = 0;
          if (typeof payload.delta === "number" && Number.isFinite(payload.delta)) {
            const delta = Math.trunc(payload.delta);
            actualDelta = delta;
            const currentStock = Math.max(0, Number(prod.stock_quantity ?? 0));
            if (delta < 0 && currentStock < Math.abs(delta)) {
              const deficit = Math.abs(delta) - currentStock;
              autoRestockedUnits += deficit;
              const supplierId = await resolveDefaultSupplierIdForTenant(
                trx as any,
                opts.tenantId,
                opts.actorUserId,
              );
              const invId = generateId();
              await trx("inventory").insert({
                id: invId,
                tenant_id: opts.tenantId,
                user_id: opts.actorUserId,
                supplier_id: supplierId,
                product_category_id: prod.category_id,
                product_id: productId,
                quantity: deficit,
                restock_date: nowIso.slice(0, 10),
                created_at: nowIso,
                updated_at: nowIso,
              });

              await trx("products")
                .where({ id: productId, tenant_id: opts.tenantId })
                .update({
                  stock_quantity: db.raw("stock_quantity + ?", [deficit]),
                  version: db.raw("COALESCE(version, 1) + 1"),
                  updated_at: nowIso,
                });

              eventsToPublish.push(
                await insertSyncEvent(trx, {
                  tenantId: opts.tenantId,
                  entityType: "inventory",
                  entityId: invId,
                  action: "upsert",
                  actorUserId: opts.actorUserId,
                }),
              );
            }

            await trx("products")
              .where({ id: productId, tenant_id: opts.tenantId })
              .update({
                stock_quantity: db.raw("stock_quantity + ?", [delta]),
                version: db.raw("COALESCE(version, 1) + 1"),
                updated_at: nowIso,
              });
          } else if (
            typeof payload.setQuantity === "number" &&
            Number.isFinite(payload.setQuantity)
          ) {
            const nextQty = Math.max(0, Math.trunc(payload.setQuantity));
            actualDelta = nextQty - Number(prod.stock_quantity ?? 0);
            await trx("products")
              .where({ id: productId, tenant_id: opts.tenantId })
              .update({
                stock_quantity: nextQty,
                version: db.raw("COALESCE(version, 1) + 1"),
                updated_at: nowIso,
              });
          } else {
            throw new HttpStatusError(
              "Stock adjustment conflict does not contain a valid quantity change.",
              400,
            );
          }

          const refreshed = await trx("products")
            .where({ id: productId, tenant_id: opts.tenantId })
            .first("stock_quantity", "version");

          await trx("idempotency_keys")
            .insert({
              id: generateId(),
              tenant_id: opts.tenantId,
              client_mutation_id: clientMutationId,
              endpoint: String(conflict.endpoint || ""),
              status_code: 200,
              response_json: JSON.stringify({
                id: productId,
                stockQuantity: Number(refreshed?.stock_quantity ?? 0),
              }),
              created_at: nowIso,
            })
            .onConflict(["tenant_id", "client_mutation_id"])
            .ignore();

          eventsToPublish.push(
            await insertSyncEvent(trx, {
              tenantId: opts.tenantId,
              entityType: "product",
              entityId: productId,
              action: "stock_delta",
              payload: {
                delta: actualDelta,
                stock_quantity: Number(refreshed?.stock_quantity ?? 0),
                version: Number(refreshed?.version ?? 1),
                reason: payload.reason ? String(payload.reason) : undefined,
              },
              actorUserId: opts.actorUserId,
            }),
          );
        } else if (key === "product:restock") {
          const productId = extractProductIdFromConflict(
            String(conflict.endpoint || ""),
            payload,
          );
          const qty = Math.trunc(Number(payload.quantity ?? 0));
          if (!productId || !Number.isFinite(qty) || qty <= 0) {
            throw new HttpStatusError("Invalid restock payload.", 400);
          }
          const prod = await trx("products")
            .where({ id: productId, tenant_id: opts.tenantId })
            .first("id", "category_id");
          if (!prod) {
            throw new HttpStatusError(
              "Product no longer exists. Discard this conflict instead.",
              409,
            );
          }

          const supplierId = await resolveDefaultSupplierIdForTenant(
            trx as any,
            opts.tenantId,
            opts.actorUserId,
          );
          const invId = generateId();
          const restockDate = payload.restockDate
            ? String(payload.restockDate).slice(0, 10)
            : nowIso.slice(0, 10);

          await trx("inventory").insert({
            id: invId,
            tenant_id: opts.tenantId,
            user_id: opts.actorUserId,
            supplier_id: supplierId,
            product_category_id: prod.category_id,
            product_id: productId,
            quantity: qty,
            restock_date: restockDate,
            created_at: nowIso,
            updated_at: nowIso,
          });

          await trx("products")
            .where({ id: productId, tenant_id: opts.tenantId })
            .update({
              stock_quantity: db.raw("stock_quantity + ?", [qty]),
              version: db.raw("COALESCE(version, 1) + 1"),
              updated_at: nowIso,
            });

          const refreshed = await trx("products")
            .where({ id: productId, tenant_id: opts.tenantId })
            .first("stock_quantity", "version");

          await trx("idempotency_keys")
            .insert({
              id: generateId(),
              tenant_id: opts.tenantId,
              client_mutation_id: clientMutationId,
              endpoint: "POST:/api/mobile/v1/inventory/restocks",
              status_code: 201,
              response_json: JSON.stringify({ id: invId, productId, quantity: qty }),
              created_at: nowIso,
            })
            .onConflict(["tenant_id", "client_mutation_id"])
            .ignore();

          eventsToPublish.push(
            await insertSyncEvent(trx, {
              tenantId: opts.tenantId,
              entityType: "inventory",
              entityId: invId,
              action: "upsert",
              actorUserId: opts.actorUserId,
            }),
          );
          eventsToPublish.push(
            await insertSyncEvent(trx, {
              tenantId: opts.tenantId,
              entityType: "product",
              entityId: productId,
              action: "stock_delta",
              payload: {
                delta: qty,
                stock_quantity: Number(refreshed?.stock_quantity ?? 0),
                version: Number(refreshed?.version ?? 1),
              },
              actorUserId: opts.actorUserId,
            }),
          );
        } else if (key === "product:update") {
          const productId = extractEntityIdFromEndpoint(
            String(conflict.endpoint || ""),
            "products",
          );
          if (!productId) {
            throw new HttpStatusError("Product ID missing on update conflict.", 400);
          }
          const existingProd = await trx("products")
            .where({ id: productId, tenant_id: opts.tenantId })
            .first("id");
          if (!existingProd) {
            throw new HttpStatusError(
              "Product no longer exists. Discard this conflict instead.",
              409,
            );
          }

          const updates: Record<string, any> = {
            updated_at: nowIso,
            version: db.raw("COALESCE(version, 1) + 1"),
          };
          if (typeof payload.name === "string" && payload.name.trim()) {
            updates.name = payload.name.trim();
          }
          if (payload.barcode !== undefined) {
            updates.barcode = String(payload.barcode ?? "").trim();
          }
          if (payload.description !== undefined) {
            updates.description = String(payload.description ?? "").trim();
          }
          if (typeof payload.costPrice === "number") {
            updates.cost_price = Math.max(0, payload.costPrice);
          }
          if (typeof payload.unitPrice === "number") {
            updates.unit_price = Math.max(0, payload.unitPrice);
          }
          if (typeof payload.lowStockThreshold === "number") {
            updates.low_stock_threshold = Math.max(1, Math.trunc(payload.lowStockThreshold));
          }
          if (typeof payload.active === "boolean") {
            updates.is_active = payload.active ? 1 : 0;
          }

          await trx("products")
            .where({ id: productId, tenant_id: opts.tenantId })
            .update(updates);

          await trx("idempotency_keys")
            .insert({
              id: generateId(),
              tenant_id: opts.tenantId,
              client_mutation_id: clientMutationId,
              endpoint: String(conflict.endpoint || ""),
              status_code: 200,
              response_json: JSON.stringify({ id: productId }),
              created_at: nowIso,
            })
            .onConflict(["tenant_id", "client_mutation_id"])
            .ignore();

          eventsToPublish.push(
            await insertSyncEvent(trx, {
              tenantId: opts.tenantId,
              entityType: "product",
              entityId: productId,
              action: "upsert",
              actorUserId: opts.actorUserId,
            }),
          );
        } else if (key === "customer:update") {
          const customerId = extractEntityIdFromEndpoint(
            String(conflict.endpoint || ""),
            "customers",
          );
          if (!customerId) {
            throw new HttpStatusError("Customer ID missing.", 400);
          }
          const existingCust = await trx("customers")
            .where({ id: customerId, tenant_id: opts.tenantId })
            .first("id");
          if (!existingCust) {
            throw new HttpStatusError("Customer no longer exists.", 409);
          }
          const updates: Record<string, any> = { updated_at: nowIso };
          if (typeof payload.name === "string" && payload.name.trim()) {
            updates.name = payload.name.trim();
          }
          if (payload.email !== undefined) {
            updates.email = payload.email ? String(payload.email).trim() : null;
          }
          if (payload.phonenumber !== undefined) {
            updates.phonenumber = payload.phonenumber
              ? String(payload.phonenumber).trim()
              : null;
          }
          if (payload.address !== undefined) {
            updates.address = payload.address ? String(payload.address).trim() : null;
          }
          await trx("customers")
            .where({ id: customerId, tenant_id: opts.tenantId })
            .update(updates);

          await trx("idempotency_keys")
            .insert({
              id: generateId(),
              tenant_id: opts.tenantId,
              client_mutation_id: clientMutationId,
              endpoint: String(conflict.endpoint || ""),
              status_code: 200,
              response_json: JSON.stringify({ id: customerId }),
              created_at: nowIso,
            })
            .onConflict(["tenant_id", "client_mutation_id"])
            .ignore();

          eventsToPublish.push(
            await insertSyncEvent(trx, {
              tenantId: opts.tenantId,
              entityType: "customer",
              entityId: customerId,
              action: "upsert",
              actorUserId: opts.actorUserId,
            }),
          );
        } else if (key === "supplier:update") {
          const supplierId = extractEntityIdFromEndpoint(
            String(conflict.endpoint || ""),
            "suppliers",
          );
          if (!supplierId) {
            throw new HttpStatusError("Supplier ID missing.", 400);
          }
          const existingSup = await trx("suppliers")
            .where({ id: supplierId, tenant_id: opts.tenantId })
            .first("id");
          if (!existingSup) {
            throw new HttpStatusError("Supplier no longer exists.", 409);
          }
          const updates: Record<string, any> = { updated_at: nowIso };
          if (typeof payload.name === "string" && payload.name.trim()) {
            updates.name = payload.name.trim();
          }
          if (typeof payload.companyName === "string" && payload.companyName.trim()) {
            updates.company_name = payload.companyName.trim();
          }
          if (payload.email !== undefined) {
            updates.email = payload.email ? String(payload.email).trim() : null;
          }
          if (payload.phonenumber !== undefined) {
            updates.phonenumber = payload.phonenumber
              ? String(payload.phonenumber).trim()
              : null;
          }
          if (payload.address !== undefined) {
            updates.address = payload.address ? String(payload.address).trim() : null;
          }
          if (typeof payload.isActive === "boolean") {
            updates.is_active = payload.isActive ? 1 : 0;
          }
          await trx("suppliers")
            .where({ id: supplierId, tenant_id: opts.tenantId })
            .update(updates);

          await trx("idempotency_keys")
            .insert({
              id: generateId(),
              tenant_id: opts.tenantId,
              client_mutation_id: clientMutationId,
              endpoint: String(conflict.endpoint || ""),
              status_code: 200,
              response_json: JSON.stringify({ id: supplierId }),
              created_at: nowIso,
            })
            .onConflict(["tenant_id", "client_mutation_id"])
            .ignore();

          eventsToPublish.push(
            await insertSyncEvent(trx, {
              tenantId: opts.tenantId,
              entityType: "supplier",
              entityId: supplierId,
              action: "upsert",
              actorUserId: opts.actorUserId,
            }),
          );
        } else {
          throw new HttpStatusError(
            "This conflict type cannot be force-applied safely. Please discard it instead.",
            400,
          );
        }

        await trx("sync_conflicts")
          .where({ id: conflict.id, tenant_id: opts.tenantId, status: "open" })
          .update({
            status: "applied",
            resolved_by_user_id: opts.actorUserId,
            resolution_note:
              cleanNote ??
              (autoRestockedUnits > 0
                ? `Force-applied with auto-restock (+${autoRestockedUnits} units)`
                : "Force-applied by store administrator"),
            resolved_sale_id: resolvedSaleId,
            resolved_at: nowIso,
            updated_at: nowIso,
          });

        eventsToPublish.push(
          await insertSyncEvent(trx, {
            tenantId: opts.tenantId,
            entityType: "sync_conflict",
            entityId: String(conflict.id),
            action: "upsert",
            payload: {
              conflictId: String(conflict.id),
              clientMutationId,
              status: "applied",
              entityType: String(conflict.entity_type),
              operation: String(conflict.operation),
              resolvedSaleId,
              autoRestockedUnits,
              resolvedAt: nowIso,
            },
            actorUserId: opts.actorUserId,
          }),
        );
      }
    }

    await trx("audit_logs").insert({
      id: generateId(),
      tenant_id: opts.tenantId,
      user_id: opts.actorUserId,
      entity_type: "sync_conflict",
      entity_id: String(conflict.id),
      action: opts.decision === "apply" ? "approve" : "cancel",
      old_values: JSON.stringify({
        status: "open",
        client_mutation_id: conflict.client_mutation_id,
        entity_type: conflict.entity_type,
        operation: conflict.operation,
      }),
      new_values: JSON.stringify({
        status: opts.decision === "apply" ? "applied" : "discarded",
        autoRestockedUnits,
        resolvedSaleId,
        note: cleanNote,
      }),
      created_at: nowIso,
    });

    await trx("activity_logs").insert({
      id: generateId(),
      tenant_id: opts.tenantId,
      user_id: opts.actorUserId,
      activity_type:
        opts.decision === "apply"
          ? "sync_conflict_applied"
          : "sync_conflict_discarded",
      title:
        opts.decision === "apply"
          ? `Force-applied mobile sync conflict (${formatOperationLabel(String(conflict.entity_type), String(conflict.operation))})`
          : `Discarded mobile sync conflict (${formatOperationLabel(String(conflict.entity_type), String(conflict.operation))})`,
      description:
        cleanNote ||
        (opts.decision === "apply" && autoRestockedUnits > 0
          ? `Auto-restocked ${autoRestockedUnits} deficit units before applying sale.`
          : String(conflict.conflict_reason || "")),
      metadata: JSON.stringify({
        conflictId: String(conflict.id),
        clientMutationId: String(conflict.client_mutation_id),
        autoRestockedUnits,
        resolvedSaleId,
      }),
      created_at: nowIso,
    });

    await trx.commit();
  } catch (err) {
    await trx.rollback();
    throw err;
  }

  for (const evt of eventsToPublish) {
    publishSyncEvent(evt);
  }

  const hydrated = await fetchHydratedConflictById(opts.tenantId, opts.conflictId);
  if (!hydrated) {
    throw new HttpStatusError("Resolved conflict could not be reloaded.", 500);
  }

  return {
    conflict: hydrated,
    alreadyResolvedByReplay,
    autoRestockedUnits,
    resolvedSaleId,
  };
}
