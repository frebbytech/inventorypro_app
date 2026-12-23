import "server-only";
import type { Knex } from "knex";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import db from "@/db/knex";
import { getAuthSession } from "@/lib/auth";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import type { AuditLog } from "@/types/globals";
import { generateId } from "@/utils/generator";
import { getClientAddress } from "@/lib/client-address";

export interface AuditEntry {
  tenantId: string;
  /** Empty for events without a signed-in employee, such as a failed sign-in. */
  userId?: string | null;
  entityType: string;
  entityId: string;
  action: AuditLog["action"];
  oldValues?: unknown;
  newValues?: unknown;
}

function toJson(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Where the current request came from. */
export async function getRequestOrigin(): Promise<{
  ipAddress: string | null;
  userAgent: string | null;
}> {
  try {
    const list = await headers();
    return {
      ipAddress: await getClientAddress(),
      userAgent: list.get("user-agent"),
    };
  } catch {
    // Scheduled jobs run without a request.
    return { ipAddress: null, userAgent: null };
  }
}

/**
 * Write an entry that nobody can change or delete afterwards. Pass the transaction of
 * the change itself, so that neither is saved without the other.
 */
export async function recordAudit(
  connection: Knex | Knex.Transaction,
  entry: AuditEntry,
): Promise<void> {
  const { ipAddress, userAgent } = await getRequestOrigin();
  await connection("audit_logs").insert({
    id: generateId(),
    tenant_id: entry.tenantId,
    user_id: entry.userId ?? null,
    entity_type: entry.entityType,
    entity_id: entry.entityId.slice(0, 100),
    action: entry.action,
    old_values: toJson(entry.oldValues),
    new_values: toJson(entry.newValues),
    ip_address: ipAddress?.slice(0, 45) ?? null,
    user_agent: userAgent,
    created_at: new Date().toISOString(),
  });
}

/** Sign-ins, lockouts and Super Admin actions. A failure here must not block them. */
export async function recordSecurityEvent(input: {
  event: string;
  tenantId?: string | null;
  userId?: string | null;
  subjectId?: string;
  action?: AuditLog["action"];
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await recordAudit(db, {
      tenantId: input.tenantId || DEFAULT_TENANT_ID,
      userId: input.userId,
      entityType: "security",
      entityId: input.subjectId || input.userId || "unknown",
      action: input.action ?? "login",
      newValues: { event: input.event, ...input.details },
    });
  } catch (error) {
    console.error(`[security] Could not record "${input.event}":`, error);
  }
}

/** An entry in the name of the signed-in employee. */
export async function createAuditLog(logData: {
  entity_type: string;
  entity_id: string;
  action: AuditLog["action"];
  old_values?: unknown;
  new_values?: unknown;
}): Promise<void> {
  const session = await getAuthSession();
  if (!session?.id) throw new Error("Unauthorized");

  await recordAudit(db, {
    tenantId: session.tenant_id || DEFAULT_TENANT_ID,
    userId: session.id,
    entityType: logData.entity_type,
    entityId: logData.entity_id,
    action: logData.action,
    oldValues: logData.old_values,
    newValues: logData.new_values,
  });
  try {
    revalidatePath("/logs");
  } catch {
    // Outside a page request there is nothing to refresh.
  }
}
