/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import { revalidatePath } from "next/cache";
import db from "@/db/knex";
import { createActivityLog } from "@/lib/activity-log";
import { createAuditLog } from "@/lib/audit";
import { getCurrentUser } from "@/actions/_actions";
import { createUserSession, setAuthCookie } from "@/lib/auth";
import { emitSyncEvent } from "@/lib/sync-bus";
import {
  createTwoFactorChallengeToken,
  issueAndSendTwoFactorCode,
  normalizeTwoFactorMethod,
} from "@/lib/security";
import {
  Result,
  type StaffTwoFactorAccount,
  type TwoFactorMethod,
} from "@/types/globals";
import { generateId } from "@/utils/generator";
import { checkRole } from "@/utils/roles";
import {
  checkTwoFactorCode,
  findUserForNewCode,
  recordSuccessfulSignIn,
} from "@/lib/sign-in";

function mapUserToTwoFactorAccount(
  row: any,
  currentUserId?: string,
): StaffTwoFactorAccount {
  const firstname = String(row.firstname || "").trim();
  const lastname = String(row.lastname || "").trim();
  const fullname =
    `${firstname} ${lastname}`.trim() || String(row.username || "");

  return {
    id: row.id,
    username: row.username || "",
    email: row.email || "",
    firstname,
    lastname,
    fullname,
    phonenumber: row.phonenumber || "",
    role: row.role === "admin" ? "admin" : "member",
    two_factor_enabled: Boolean(row.two_factor_enabled),
    two_factor_method: normalizeTwoFactorMethod(row.two_factor_method),
    two_factor_updated_at: row.two_factor_updated_at
      ? new Date(row.two_factor_updated_at).toISOString()
      : null,
    last_login_at: row.last_login_at
      ? new Date(row.last_login_at).toISOString()
      : null,
    isCurrentUser: Boolean(currentUserId && row.id === currentUserId),
  };
}

/**
 * Fetch all accounts in the admin's workspace with their 2FA status — admin only.
 */
export async function getStaffTwoFactorAccounts(): Promise<
  Result<StaffTwoFactorAccount[]>
> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.tenant_id) {
      return Result.fail("Unauthorized");
    }

    const rows = await db("users")
      .select(
        "id",
        "username",
        "email",
        "firstname",
        "lastname",
        "phonenumber",
        "role",
        "two_factor_enabled",
        "two_factor_method",
        "two_factor_updated_at",
        "last_login_at",
        "created_at",
      )
      .where("tenant_id", currentUser.tenant_id)
      .orderByRaw("CASE WHEN role = 'member' THEN 0 ELSE 1 END")
      .orderBy("firstname", "asc")
      .orderBy("username", "asc");

    return Result.ok(
      rows.map((row) => mapUserToTwoFactorAccount(row, currentUser.id)),
    );
  } catch (error: any) {
    console.error("Failed to fetch staff 2FA accounts:", error);
    return Result.fail(
      error?.message || "Failed to load staff security settings",
    );
  }
}

/**
 * Enable, disable, or change the 2FA delivery method for a staff account — admin only.
 */
export async function updateUserTwoFactor(input: {
  userId: string;
  enabled: boolean;
  method?: TwoFactorMethod;
}): Promise<Result<StaffTwoFactorAccount>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.tenant_id) {
      return Result.fail("Unauthorized");
    }

    const tenantId = currentUser.tenant_id;

    const target = await db("users")
      .select(
        "id",
        "tenant_id",
        "username",
        "email",
        "firstname",
        "lastname",
        "phonenumber",
        "role",
        "two_factor_enabled",
        "two_factor_method",
        "two_factor_updated_at",
        "last_login_at",
      )
      .where({ id: input.userId, tenant_id: tenantId })
      .first();

    if (!target) {
      return Result.fail("Staff account not found");
    }

    const nextMethod = normalizeTwoFactorMethod(
      input.method ?? target.two_factor_method,
    );

    if (input.enabled) {
      if (nextMethod === "email" && !String(target.email || "").trim()) {
        return Result.fail(
          `${target.username} does not have an email address on file for Email 2FA.`,
        );
      }
      if (nextMethod === "sms" && !String(target.phonenumber || "").trim()) {
        return Result.fail(
          `${target.username} does not have a phone number on file for SMS 2FA.`,
        );
      }
    }

    const nowIso = new Date().toISOString();

    await db("users")
      .where({ id: input.userId, tenant_id: tenantId })
      .update({
        two_factor_enabled: input.enabled ? 1 : 0,
        two_factor_method: nextMethod,
        two_factor_updated_at: nowIso,
      });

    if (!input.enabled) {
      await db("two_factor_codes")
        .where({ user_id: input.userId, tenant_id: tenantId })
        .whereNull("consumed_at")
        .update({ consumed_at: nowIso })
        .catch(() => {});
    }

    await createAuditLog({
      entity_type: "user",
      entity_id: input.userId,
      action: "update",
      old_values: {
        two_factor_enabled: Boolean(target.two_factor_enabled),
        two_factor_method: normalizeTwoFactorMethod(target.two_factor_method),
      },
      new_values: {
        two_factor_enabled: input.enabled,
        two_factor_method: nextMethod,
      },
    }).catch(() => {});

    await createActivityLog({
      activity_type: "user_two_factor_updated",
      title: `${input.enabled ? "Enabled" : "Disabled"} 2FA for ${target.username}`,
      description: `Two-factor authentication ${input.enabled ? `enabled via ${nextMethod.toUpperCase()}` : "disabled"} by admin`,
      metadata: {
        user_id: input.userId,
        two_factor_enabled: input.enabled,
        two_factor_method: nextMethod,
      },
    }).catch(() => {});

    const updated = await db("users")
      .select(
        "id",
        "username",
        "email",
        "firstname",
        "lastname",
        "phonenumber",
        "role",
        "two_factor_enabled",
        "two_factor_method",
        "two_factor_updated_at",
        "last_login_at",
      )
      .where({ id: input.userId, tenant_id: tenantId })
      .first();

    revalidatePath("/admin/settings");
    revalidatePath("/admin/employee");
    await emitSyncEvent({
      tenantId,
      entityType: "employee",
      entityId: input.userId,
      action: "upsert",
      actorUserId: currentUser.id,
    });

    return Result.ok(mapUserToTwoFactorAccount(updated, currentUser.id));
  } catch (error: any) {
    console.error("Failed to update user 2FA setting:", error);
    return Result.fail(
      error?.message || "Failed to update two-factor authentication setting",
    );
  }
}

/**
 * Bulk enable or disable 2FA for multiple staff accounts within tenant — admin only.
 */
export async function bulkUpdateStaffTwoFactor(input: {
  userIds: string[];
  enabled: boolean;
}): Promise<
  Result<{
    updatedCount: number;
    skippedUsernames: string[];
  }>
> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  if (!input.userIds.length) {
    return Result.fail("No staff accounts selected");
  }

  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.tenant_id) {
      return Result.fail("Unauthorized");
    }

    const tenantId = currentUser.tenant_id;

    const targets = await db("users")
      .select(
        "id",
        "username",
        "email",
        "phonenumber",
        "two_factor_enabled",
        "two_factor_method",
      )
      .where("tenant_id", tenantId)
      .whereIn("id", input.userIds);

    const eligibleIds: string[] = [];
    const skippedUsernames: string[] = [];

    for (const user of targets) {
      if (user.id === currentUser.id) {
        continue;
      }

      const method = normalizeTwoFactorMethod(user.two_factor_method);
      if (input.enabled) {
        const hasTarget =
          method === "sms"
            ? Boolean(String(user.phonenumber || "").trim())
            : Boolean(String(user.email || "").trim());
        if (!hasTarget) {
          skippedUsernames.push(user.username || user.id);
          continue;
        }
      }

      eligibleIds.push(user.id);
    }

    const nowIso = new Date().toISOString();

    if (eligibleIds.length > 0) {
      await db("users")
        .where("tenant_id", tenantId)
        .whereIn("id", eligibleIds)
        .update({
          two_factor_enabled: input.enabled ? 1 : 0,
          two_factor_updated_at: nowIso,
        });

      if (!input.enabled) {
        await db("two_factor_codes")
          .where("tenant_id", tenantId)
          .whereIn("user_id", eligibleIds)
          .whereNull("consumed_at")
          .update({ consumed_at: nowIso })
          .catch(() => {});
      }

      await createAuditLog({
        entity_type: "user",
        entity_id: eligibleIds.join(","),
        action: "update",
        new_values: {
          two_factor_enabled: input.enabled,
          affected_count: eligibleIds.length,
        },
      }).catch(() => {});

      await createActivityLog({
        activity_type: "bulk_two_factor_updated",
        title: `${input.enabled ? "Enabled" : "Disabled"} 2FA for ${eligibleIds.length} staff account${eligibleIds.length === 1 ? "" : "s"}`,
        description: `Bulk 2FA update applied by admin`,
        metadata: {
          user_ids: eligibleIds,
          two_factor_enabled: input.enabled,
          skipped_usernames: skippedUsernames,
        },
      }).catch(() => {});

      await emitSyncEvent({
        tenantId,
        entityType: "employee",
        entityId: eligibleIds.join(","),
        action: "refresh",
        actorUserId: currentUser.id,
      });
    }

    revalidatePath("/admin/settings");
    revalidatePath("/admin/employee");

    return Result.ok({
      updatedCount: eligibleIds.length,
      skippedUsernames,
    });
  } catch (error: any) {
    console.error("Failed to bulk update staff 2FA:", error);
    return Result.fail(
      error?.message || "Failed to update staff 2FA settings",
    );
  }
}

/**
 * Verify a 6-digit 2FA login code and complete session authentication.
 */
export async function verifyTwoFactorLogin(input: {
  challengeToken: string;
  code: string;
}): Promise<
  Result<{
    id: string;
    role: string;
    username: string;
    tenant_id?: string;
    tenant_slug?: string;
  }>
> {
  try {
    const signIn = await checkTwoFactorCode({
      challengeToken: String(input.challengeToken ?? ""),
      code: String(input.code ?? ""),
      channel: "web",
    });
    if (!signIn.ok) return Result.fail(signIn.message);
    const { user, tenantId, tenantSlug } = signIn;

    const token = await createUserSession({
      userId: user.id,
      tenantId,
      tenantSlug,
      username: user.username,
      role: user.role || "member",
    });

    await setAuthCookie(token);
    await recordSuccessfulSignIn(user, tenantId, "web");

    await createActivityLog({
      activity_type: "user_login",
      title: `User ${user.username} signed in`,
      description: "User completed two-factor authentication",
      metadata: {
        user_id: user.id,
        tenant_id: tenantId,
        two_factor_method: normalizeTwoFactorMethod(user.two_factor_method),
      },
    }).catch(() => {});

    return Result.ok({
      id: user.id,
      role: user.role || "member",
      username: user.username,
      tenant_id: tenantId,
      tenant_slug: tenantSlug,
    });
  } catch (error: any) {
    console.error("2FA verification failed:", error);
    return Result.fail(error?.message || "Two-factor verification failed");
  }
}

/**
 * Re-issue a fresh 6-digit 2FA verification code using the active challenge token.
 */
export async function resendTwoFactorCode(input: {
  challengeToken: string;
}): Promise<
  Result<{
    challengeToken: string;
    method: TwoFactorMethod;
    maskedTarget: string;
  }>
> {
  try {
    const found = await findUserForNewCode(String(input.challengeToken ?? ""), "web");
    if (!found.ok) return Result.fail(found.message);
    const { user, tenantId } = found;
    const dispatch = await issueAndSendTwoFactorCode({
      ...user,
      tenant_id: tenantId,
    });
    if (!dispatch.success || !dispatch.codeId) {
      return Result.fail(
        dispatch.error || "Unable to resend verification code.",
      );
    }

    const nextChallengeToken = await createTwoFactorChallengeToken({
      userId: user.id,
      tenantId,
      codeId: dispatch.codeId,
      method: dispatch.method,
    });

    return Result.ok({
      challengeToken: nextChallengeToken,
      method: dispatch.method,
      maskedTarget: dispatch.maskedTarget || "",
    });
  } catch (error: any) {
    console.error("Failed to resend 2FA code:", error);
    return Result.fail(error?.message || "Failed to resend verification code");
  }
}
