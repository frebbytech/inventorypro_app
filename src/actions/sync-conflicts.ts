"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/actions/_actions";
import { HttpStatusError } from "@/lib/mobile-api";
import {
  listTenantSyncConflicts,
  resolveSyncConflict,
} from "@/lib/sync-conflicts";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import { Result } from "@/types/globals";
import type {
  ResolveSyncConflictResult,
  SyncConflictItem,
  SyncConflictStatus,
} from "@/types/sync-conflicts";
import { checkRole } from "@/utils/roles";

export interface SyncConflictsListPayload {
  conflicts: SyncConflictItem[];
  openCount: number;
  appliedCount: number;
  discardedCount: number;
}

export async function getSyncConflictsAction(
  status: SyncConflictStatus | "all" = "all",
): Promise<Result<SyncConflictsListPayload>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Administrator permission is required.");
  }

  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) {
      return Result.fail("Unauthorized");
    }

    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;
    const data = await listTenantSyncConflicts({
      tenantId,
      status,
      limit: 150,
    });

    return Result.ok(data);
  } catch (err) {
    const message =
      err instanceof HttpStatusError
        ? err.message
        : "Failed to load sync conflicts.";
    return Result.fail(message);
  }
}

export async function forceApplySyncConflictAction(input: {
  conflictId: string;
  note?: string;
}): Promise<Result<ResolveSyncConflictResult>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Administrator permission is required.");
  }

  const conflictId = String(input?.conflictId || "").trim();
  if (!conflictId) {
    return Result.fail("Invalid conflict identifier.");
  }

  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) {
      return Result.fail("Unauthorized");
    }

    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;
    const resolved = await resolveSyncConflict({
      tenantId,
      conflictId,
      actorUserId: currentUser.id,
      decision: "apply",
      note: input.note,
    });

    revalidatePath("/admin/settings");
    revalidatePath("/admin/product");
    revalidatePath("/sales");
    revalidatePath("/logs");

    return Result.ok(resolved);
  } catch (err) {
    const message =
      err instanceof HttpStatusError
        ? err.message
        : "Failed to force-apply sync conflict.";
    return Result.fail(message);
  }
}

export async function discardSyncConflictAction(input: {
  conflictId: string;
  note?: string;
}): Promise<Result<ResolveSyncConflictResult>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Administrator permission is required.");
  }

  const conflictId = String(input?.conflictId || "").trim();
  if (!conflictId) {
    return Result.fail("Invalid conflict identifier.");
  }

  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) {
      return Result.fail("Unauthorized");
    }

    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;
    const resolved = await resolveSyncConflict({
      tenantId,
      conflictId,
      actorUserId: currentUser.id,
      decision: "discard",
      note: input.note,
    });

    revalidatePath("/admin/settings");
    revalidatePath("/logs");

    return Result.ok(resolved);
  } catch (err) {
    const message =
      err instanceof HttpStatusError
        ? err.message
        : "Failed to discard sync conflict.";
    return Result.fail(message);
  }
}
