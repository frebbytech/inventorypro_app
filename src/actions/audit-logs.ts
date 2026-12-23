/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import db from "@/db/knex";
import { AuditLogView, Result } from "@/types/globals";
import { checkRole } from "@/utils/roles";
import { getCurrentUser } from "./_actions";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";

/**
 * Get all logs – admin gets all in workspace, others see only their own.
 */
export async function getLogs(): Promise<Result<AuditLogView[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const query = db("v_audit_logs")
      .where("tenant_id", tenantId)
      .select("*")
      .orderBy("created_at", "desc");

    const isAdmin = await checkRole("admin");
    if (!isAdmin) {
      query.where("user_id", currentUser.id);
    }
    const logs = await query;
    return Result.ok(logs);
  } catch (error: any) {
    console.error("Failed to fetch logs:", error);
    return Result.fail(error?.message || "Failed to fetch logs");
  }
}

/**
 * Get a single log by ID.
 */
export async function getLog(id: string): Promise<Result<AuditLogView>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const query = db("v_audit_logs")
      .select("*")
      .where({ id, tenant_id: tenantId });

    const isAdmin = await checkRole("admin");
    if (!isAdmin) {
      query.andWhere("user_id", currentUser.id);
    }

    const log = await query.first();
    if (!log) {
      return Result.fail("Log not found");
    }
    return Result.ok(log);
  } catch (error: any) {
    console.error("Failed to fetch log:", error);
    return Result.fail(error?.message || "Failed to fetch log");
  }
}

/**
 * Get all logs for a specific entity (by entity_id).
 */
export async function getEntityLogs(
  entityId: string,
): Promise<Result<AuditLogView[]>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) return Result.fail("Unauthorized");
    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    const logs = await db("v_audit_logs")
      .select("*")
      .where({ entity_id: entityId, tenant_id: tenantId })
      .orderBy("created_at", "desc");
    return Result.ok(logs);
  } catch (error: any) {
    console.error("Failed to fetch entity logs:", error);
    return Result.fail(error?.message || "Failed to fetch entity logs");
  }
}

/**
 * Get logs for a specific user (admin only).
 */
export async function getUserLogs(userId: string): Promise<Result<AuditLogView[]>> {
  const currentUser = await getCurrentUser();
  const isAdmin = await checkRole("admin");
  if (!currentUser?.id || !isAdmin) {
    return Result.fail("Not authorized to view these logs");
  }
  const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

  try {
    const logs = await db("v_audit_logs")
      .select("*")
      .where({ user_id: userId, tenant_id: tenantId })
      .orderBy("created_at", "desc");
    return Result.ok(logs);
  } catch (error: any) {
    console.error("Failed to fetch user logs:", error);
    return Result.fail(error?.message || "Failed to fetch user logs");
  }
}
