import "server-only";
import { EventEmitter } from "node:events";
import type { Knex } from "knex";
import db from "@/db/knex";
import { generateId } from "@/utils/generator";
import { HttpStatusError } from "@/lib/mobile-error";

export type SyncEntityType =
  | "product"
  | "category"
  | "sale"
  | "inventory"
  | "customer"
  | "supplier"
  | "supplier_transaction"
  | "notification"
  | "message"
  | "settings"
  | "employee"
  | "sync_conflict";

export type SyncActionType = "upsert" | "delete" | "stock_delta" | "refresh";

export interface SyncEventRecord {
  cursor: number;
  tenant_id: string;
  entity_type: SyncEntityType;
  entity_id: string;
  action: SyncActionType;
  payload: Record<string, unknown> | null;
  actor_user_id: string | null;
  created_at: string;
}

/** How often a server looks for changes that another server saved. */
const POLL_MS = 3_000;

interface SyncBus {
  emitter: EventEmitter;
  timer: ReturnType<typeof setInterval> | null;
  /** The newest event of any store that this server knows of. */
  cursor: number | null;
  isPolling: boolean;
}

const globalForSyncBus = globalThis as typeof globalThis & {
  __inventoryProSyncBus?: SyncBus;
};

const bus: SyncBus = (globalForSyncBus.__inventoryProSyncBus ??= {
  emitter: new EventEmitter().setMaxListeners(0),
  timer: null,
  cursor: null,
  isPolling: false,
});

/** Tell the screens on this server at once. Those on other servers hear of it from their poll. */
export function publishSyncEvent(event: SyncEventRecord): void {
  bus.emitter.emit(event.tenant_id);
}

/**
 * Tell the listeners of every store that has new events. All open screens share this one query,
 * and it reads only new rows, because the cursor counts up over all stores.
 */
export async function pollSyncEvents(): Promise<void> {
  if (bus.isPolling) return;
  bus.isPolling = true;
  try {
    if (bus.cursor === null) {
      const newest = await db("sync_events").max({ cursor: "cursor" }).first();
      bus.cursor = Number(newest?.cursor) || 0;
      // Something may have been saved between subscribing and this first look.
      for (const tenantId of bus.emitter.eventNames()) bus.emitter.emit(tenantId);
      return;
    }
    const changed: { tenant_id: string; cursor: number }[] = await db("sync_events")
      .where("cursor", ">", bus.cursor)
      .groupBy("tenant_id")
      .select("tenant_id")
      .max({ cursor: "cursor" });
    for (const { tenant_id: tenantId, cursor } of changed) {
      bus.cursor = Math.max(bus.cursor, cursor);
      bus.emitter.emit(tenantId);
    }
  } catch (error) {
    console.error("[sync] Could not look for new events:", error);
  } finally {
    bus.isPolling = false;
  }
}

let nextMaintenanceMs = 0;

/** An open screen keeps this server awake, which makes it the most reliable clock there is. */
function runMaintenanceNowAndThen(): void {
  if (Date.now() < nextMaintenanceMs || process.env.VITEST) return;
  nextMaintenanceMs = Date.now() + 60_000;
  // Loaded here, because the jobs themselves announce changes through this file.
  import("@/lib/maintenance")
    .then(({ runMaintenance }) => runMaintenance())
    .catch((error) => console.error("[maintenance] Could not run:", error));
}

/** Call the listener when a store has new events, whichever server saved them. */
export function subscribeTenantSync(tenantId: string, listener: () => void): () => void {
  bus.emitter.on(tenantId, listener);
  bus.timer ??= setInterval(() => {
    void pollSyncEvents();
    runMaintenanceNowAndThen();
  }, POLL_MS);
  return () => {
    bus.emitter.off(tenantId, listener);
    if (bus.emitter.eventNames().length === 0 && bus.timer) {
      clearInterval(bus.timer);
      bus.timer = null;
      bus.cursor = null;
    }
  };
}

export async function insertSyncEvent(
  knexOrTrx: Knex | Knex.Transaction,
  input: {
    tenantId: string;
    entityType: SyncEntityType;
    entityId: string;
    action: SyncActionType;
    payload?: Record<string, unknown> | null;
    actorUserId?: string | null;
  },
): Promise<SyncEventRecord> {
  const createdAt = new Date().toISOString();
  const payloadJson = input.payload ? JSON.stringify(input.payload) : null;

  const inserted = await knexOrTrx("sync_events")
    .insert({
      tenant_id: input.tenantId,
      entity_type: input.entityType,
      entity_id: input.entityId,
      action: input.action,
      payload_json: payloadJson,
      actor_user_id: input.actorUserId ?? null,
      created_at: createdAt,
    })
    .returning("cursor")
    .catch(async () => {
      const fallback = await knexOrTrx("sync_events").insert({
        tenant_id: input.tenantId,
        entity_type: input.entityType,
        entity_id: input.entityId,
        action: input.action,
        payload_json: payloadJson,
        actor_user_id: input.actorUserId ?? null,
        created_at: createdAt,
      });
      return fallback;
    });

  let cursor = 0;
  if (Array.isArray(inserted) && inserted.length > 0) {
    const first = inserted[0] as any;
    cursor = Number(typeof first === "object" ? first?.cursor : first) || 0;
  }

  if (!cursor) {
    const maxRow = await knexOrTrx("sync_events")
      .where("tenant_id", input.tenantId)
      .max("cursor as maxCursor")
      .first();
    cursor = Number(maxRow?.maxCursor) || 0;
  }

  return {
    cursor,
    tenant_id: input.tenantId,
    entity_type: input.entityType,
    entity_id: input.entityId,
    action: input.action,
    payload: input.payload ?? null,
    actor_user_id: input.actorUserId ?? null,
    created_at: createdAt,
  };
}

/**
 * Convenience helper: persists a sync_event and immediately fans out over SSE.
 * For multi-statement DB transactions, prefer insertSyncEvent(trx, ...) inside the tx
 * and publishSyncEvent(event) right after trx.commit().
 */
export async function emitSyncEvent(input: {
  tenantId: string;
  entityType: SyncEntityType;
  entityId: string;
  action: SyncActionType;
  payload?: Record<string, unknown> | null;
  actorUserId?: string | null;
}): Promise<SyncEventRecord | null> {
  try {
    const record = await insertSyncEvent(db, input);
    publishSyncEvent(record);
    return record;
  } catch (err) {
    console.warn("Failed to emit sync event:", err);
    return null;
  }
}

export async function readSyncEventsSince(
  tenantId: string,
  sinceCursor: number,
  limit: number = 500,
): Promise<{
  events: SyncEventRecord[];
  /** True when the store has more events after the last one returned. */
  hasMore: boolean;
  latestCursor: number;
  oldestAvailableCursor: number;
}> {

  // One query for each end: asked together, the database reads every event of the store.
  const ofStore = () => db("sync_events").where("tenant_id", tenantId);
  const bounds = await db
    .select({
      minCursor: ofStore().min("cursor"),
      maxCursor: ofStore().max("cursor"),
    })
    .first();

  const rows = await db("sync_events")
    .where("tenant_id", tenantId)
    .andWhere("cursor", ">", Math.max(0, Math.floor(sinceCursor)))
    .orderBy("cursor", "asc")
    .limit(limit);

  const events: SyncEventRecord[] = rows.map((row: any) => {
    let parsedPayload: Record<string, unknown> | null = null;
    if (row.payload_json) {
      try {
        parsedPayload = JSON.parse(row.payload_json);
      } catch {
        parsedPayload = null;
      }
    }
    return {
      cursor: Number(row.cursor),
      tenant_id: String(row.tenant_id),
      entity_type: row.entity_type,
      entity_id: String(row.entity_id),
      action: row.action,
      payload: parsedPayload,
      actor_user_id: row.actor_user_id ? String(row.actor_user_id) : null,
      created_at: String(row.created_at),
    };
  });

  return {
    events,
    hasMore: events.length === limit,
    latestCursor: Number(bounds?.maxCursor) || 0,
    oldestAvailableCursor: Number(bounds?.minCursor) || 0,
  };
}

export async function getLatestTenantCursor(tenantId: string): Promise<number> {
  const row = await db("sync_events")
    .where("tenant_id", tenantId)
    .max("cursor as maxCursor")
    .first();
  return Number(row?.maxCursor) || 0;
}

/**
 * Store the request's key with the change itself. Call it in the handler's
 * transaction, so that the two are saved together or not at all. `summary` is what
 * a repeat is told if the server stops before it stores the full answer.
 */
export type ClaimMutation = (
  trx: Knex | Knex.Transaction,
  summary?: Record<string, unknown>,
) => Promise<void>;

interface StoredAnswer<T> {
  replay: true;
  statusCode: number;
  body: T;
}

async function findStoredAnswer<T>(
  tenantId: string,
  key: string,
  endpoint: string,
): Promise<StoredAnswer<T> | null> {
  const existing = await db("idempotency_keys")
    .where({ tenant_id: tenantId, client_mutation_id: key })
    .first("endpoint", "status_code", "response_json");
  if (!existing) return null;
  if (existing.endpoint !== endpoint) {
    throw new HttpStatusError(
      "This request ID was already used for another change.",
      422,
    );
  }
  let body: unknown = { ok: true };
  try {
    body = JSON.parse(existing.response_json);
  } catch {
    // The change was saved, only its answer is unreadable. Never run it again.
  }
  return {
    replay: true,
    statusCode: Number(existing.status_code) || 200,
    body: body as T,
  };
}

/**
 * Run a change at most once for each request ID, also when the same request
 * arrives twice at the same moment.
 */
export async function runWithIdempotency<T>(opts: {
  tenantId: string;
  clientMutationId?: string | null;
  endpoint: string;
  handler: (claim: ClaimMutation) => Promise<{ statusCode?: number; body: T }>;
}): Promise<{ replay: boolean; statusCode: number; body: T }> {
  const { tenantId, endpoint } = opts;
  const key = opts.clientMutationId?.trim();
  if (!key) {
    const res = await opts.handler(async () => {});
    return { replay: false, statusCode: res.statusCode ?? 200, body: res.body };
  }


  const stored = await findStoredAnswer<T>(tenantId, key, endpoint);
  if (stored) return stored;

  const claim: ClaimMutation = async (trx, summary = { ok: true }) => {
    await trx("idempotency_keys").insert({
      id: generateId(),
      tenant_id: tenantId,
      client_mutation_id: key,
      endpoint,
      status_code: 200,
      response_json: JSON.stringify(summary),
      created_at: new Date().toISOString(),
    });
  };

  let result: { statusCode?: number; body: T };
  try {
    result = await opts.handler(claim);
  } catch (err) {
    // The same request may have finished in the meantime, or this one was saved
    // and failed afterwards. Either way the change exists, so report it as done.
    const saved = await findStoredAnswer<T>(tenantId, key, endpoint);
    if (saved) return saved;
    throw err;
  }

  const statusCode = result.statusCode ?? 200;
  if (statusCode >= 200 && statusCode < 300) {
    const answer = {
      status_code: statusCode,
      response_json: JSON.stringify(result.body),
    };
    await db("idempotency_keys")
      .insert({
        id: generateId(),
        tenant_id: tenantId,
        client_mutation_id: key,
        endpoint,
        ...answer,
        created_at: new Date().toISOString(),
      })
      .onConflict(["tenant_id", "client_mutation_id"])
      .merge(answer)
      .catch(() => {});
  }

  return { replay: false, statusCode, body: result.body };
}
