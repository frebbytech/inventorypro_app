/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import db from "@/db/knex";
import { User, Result, DeleteDataProps, TwoFactorMethod } from "@/types/globals";
import { checkRole } from "@/utils/roles";
import { revalidatePath } from "next/cache";
import { createAuditLog } from "@/lib/audit";
import { createActivityLog } from "@/lib/activity-log";
import { generateId } from "@/utils/generator";
import {
  DEFAULT_TENANT_ID,
  DEFAULT_TENANT_NAME,
  DEFAULT_TENANT_SLUG,
  normalizeTenantAccessMode,
} from "@/lib/tenant";
import { emitSyncEvent } from "@/lib/sync-bus";
import {
  buildDefaultSettingsRow,
  getAuthSession,
  hashPassword,
  verifyPassword,
  createUserSession,
  getSessionCookieToken,
  renewUserSession,
  revokeSessionToken,
  revokeUserSessions,
  setAuthCookie,
  getAuthSessionInfo,
  verifyJWT,
  removeAuthCookie,
  seedInitialAdmin,
  registerWorkspaceAccount,
} from "@/lib/auth";
import {
  createTwoFactorChallengeToken,
  issueAndSendTwoFactorCode,
} from "@/lib/security";
import { alertNewAdmin } from "@/lib/security-alerts";
import { getPasswordProblem } from "@/lib/password-policy";
import {
  checkSignIn,
  clearSignInFailures,
  recordSuccessfulSignIn,
} from "@/lib/sign-in";

const REMOVABLE_TENANT_TABLES = new Set([
  "products",
  "product_categories",
  "customers",
  "suppliers",
  "inventory",
  "supplier_transactions",
  "notifications",
]);

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

async function getUserFromDb(id: string) {
  return db("users as u")
    .leftJoin("tenants as t", "u.tenant_id", "t.id")
    .select(
      "u.id",
      "u.tenant_id",
      "t.name as tenant_name",
      "t.slug as tenant_slug",
      "u.firstname",
      "u.lastname",
      "u.username",
      db.raw("u.firstname || ' ' || u.lastname as fullname"),
      "u.phonenumber",
      "u.email",
      "u.role",
      "u.failed_login_attempts",
      "u.locked_until",
      "u.created_at",
      "u.updated_at",
      "u.last_login_at as lastSignedIn",
    )
    .where("u.id", id)
    .first();
}

export async function getCurrentUser() {
  const session = await getAuthSession();
  if (!session?.id) {
    return null;
  }

  const user = await db("users as u")
    .leftJoin("tenants as t", "u.tenant_id", "t.id")
    .select(
      "u.id",
      "u.tenant_id",
      "t.name as tenant_name",
      "t.slug as tenant_slug",
      "u.username",
      "u.firstname",
      "u.lastname",
      db.raw("u.firstname || ' ' || u.lastname as fullname"),
      "u.email",
      "u.phonenumber",
      "u.role",
      "u.created_at",
      "u.updated_at",
      "u.last_login_at as lastSignedIn",
    )
    .where("u.id", session.id)
    .first();

  if (!user) return null;

  return {
    ...user,
    tenant_id: user.tenant_id || session.tenant_id || DEFAULT_TENANT_ID,
    tenant_name: user.tenant_name || session.tenant_name || DEFAULT_TENANT_NAME,
    tenant_slug: user.tenant_slug || session.tenant_slug || DEFAULT_TENANT_SLUG,
  };
}

// ──────────────────────────────────────────────────────────────
// Auth Actions (Login / Register Workspace / Logout)
// ──────────────────────────────────────────────────────────────

export async function loginUser(formData: {
  usernameOrEmail: string;
  password: string;
  workspaceSlug?: string;
}): Promise<
  Result<{
    id: string;
    role: string;
    username: string;
    tenant_id?: string;
    tenant_slug?: string;
    tenant_name?: string;
    requiresTwoFactor?: boolean;
    challengeToken?: string;
    method?: TwoFactorMethod;
    maskedTarget?: string;
  }>
> {
  await seedInitialAdmin();

  try {
    const signIn = await checkSignIn({
      identifier: String(formData.usernameOrEmail ?? ""),
      password: String(formData.password ?? ""),
      workspaceSlug: formData.workspaceSlug,
      channel: "web",
    });
    if (!signIn.ok) return Result.fail(signIn.message);
    const { user, tenantId, tenantSlug, tenantName } = signIn;

    // Enforce Two-Factor Authentication if enabled for this account
    if (Boolean(user.two_factor_enabled)) {
      const dispatch = await issueAndSendTwoFactorCode({
        ...user,
        tenant_id: tenantId,
      });
      if (!dispatch.success || !dispatch.codeId) {
        return Result.fail(
          dispatch.error ||
            "Two-factor authentication is required, but verification code delivery failed.",
        );
      }

      const challengeToken = await createTwoFactorChallengeToken({
        userId: user.id,
        tenantId,
        codeId: dispatch.codeId,
        method: dispatch.method,
      });

      return Result.ok({
        id: user.id,
        role: user.role || "member",
        username: user.username,
        tenant_id: tenantId,
        tenant_slug: tenantSlug,
        tenant_name: tenantName,
        requiresTwoFactor: true,
        challengeToken,
        method: dispatch.method,
        maskedTarget: dispatch.maskedTarget || "",
      });
    }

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
      description: "User logged into system successfully",
      metadata: { user_id: user.id, tenant_id: tenantId },
    }).catch(() => {});

    return Result.ok({
      id: user.id,
      role: user.role || "member",
      username: user.username,
      tenant_id: tenantId,
      tenant_slug: tenantSlug,
      tenant_name: tenantName,
    });
  } catch (error: any) {
    console.error("Login failed:", error);
    return Result.fail("Sign-in is temporarily unavailable. Please try again.");
  }
}

export async function registerWorkspaceAction(_input: {
  storeName: string;
  username: string;
  email: string;
  password: string;
  firstname?: string;
  lastname?: string;
  phonenumber?: string;
  currency?: string;
}): Promise<
  Result<{
    id: string;
    role: string;
    username: string;
    tenant_id: string;
    tenant_slug: string;
    tenant_name: string;
  }>
> {
  return Result.fail(
    "Workspace self-registration is disabled. Contact your Super Admin to provision a new store tenant.",
  );
}

export async function logoutUser(): Promise<Result<{ success: boolean }>> {
  try {
    const token = await getSessionCookieToken();
    const decoded = token ? await verifyJWT(token) : null;
    await removeAuthCookie();
    if (token && decoded) {
      await revokeSessionToken(decoded.userId, token);
    }
    return Result.ok({ success: true });
  } catch (error: any) {
    console.error("Logout failed:", error);
    return Result.fail(error?.message || "Failed to log out");
  }
}

export async function getSessionStatus(): Promise<
  Result<{
    authenticated: boolean;
    expiresAt: number | null;
    user: any;
  }>
> {
  try {
    const info = await getAuthSessionInfo();
    if (!info || !info.session) {
      return Result.ok({ authenticated: false, expiresAt: null, user: null });
    }
    return Result.ok({
      authenticated: true,
      expiresAt: info.expiresAt,
      user: info.session,
    });
  } catch (err: any) {
    return Result.fail(err?.message || "Failed to check session status");
  }
}

export async function extendSession(): Promise<
  Result<{
    success: boolean;
    expiresAt: number;
  }>
> {
  try {
    const session = await getAuthSession();
    if (!session) {
      return Result.fail("No active session found to extend");
    }

    const currentToken = await getSessionCookieToken();
    if (!currentToken) {
      return Result.fail("No active session found to extend");
    }

    const { token: newToken, expiresAt: newExpiresAt } = await renewUserSession(
      currentToken,
      {
        userId: session.id,
        tenantId: session.tenant_id,
        tenantSlug: session.tenant_slug,
        username: session.username,
        role: session.role,
      },
    );

    await setAuthCookie(newToken);

    await createActivityLog({
      activity_type: "session_extended",
      title: `Session extended for ${session.username}`,
      description: "User extended active session from warning dialog",
      metadata: { user_id: session.id },
    }).catch(() => {});

    return Result.ok({
      success: true,
      expiresAt: newExpiresAt,
    });
  } catch (error: any) {
    console.error("Failed to extend session:", error);
    return Result.fail(error?.message || "Failed to extend session");
  }
}

// ──────────────────────────────────────────────────────────────
// Read functions (strictly tenant-scoped)
// ──────────────────────────────────────────────────────────────

export async function getUsers(): Promise<Result<User[]>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  try {
    const users: User[] = await db("users")
      .select(
        "id",
        "tenant_id",
        "firstname",
        "lastname",
        "username",
        db.raw("firstname || ' ' || lastname as fullname"),
        "phonenumber",
        "email",
        "role",
        "failed_login_attempts",
        "locked_until",
        "created_at",
        "updated_at",
      )
      .where("tenant_id", currentUser.tenant_id)
      .whereNot("id", currentUser.id)
      .orderBy("created_at", "desc");

    return Result.ok(users);
  } catch (error: any) {
    console.error("Failed to fetch users:", error);
    return Result.fail(error?.message || "Failed to fetch users");
  }
}

export async function unlockUser(
  id: string,
): Promise<Result<{ success: true }>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  try {
    const user = await getUserFromDb(id);
    if (!user || user.tenant_id !== currentUser.tenant_id) {
      return Result.fail("User not found");
    }

    await db("users")
      .where({ id, tenant_id: currentUser.tenant_id })
      .update({
        failed_login_attempts: 0,
        locked_until: null,
      });
    await clearSignInFailures(id);

    await createAuditLog({
      entity_type: "user",
      entity_id: id,
      action: "update",
      old_values: {
        locked_until: user.locked_until,
        failed_login_attempts: user.failed_login_attempts,
      },
      new_values: { locked_until: null, failed_login_attempts: 0 },
    });

    await createActivityLog({
      activity_type: "user_unlocked",
      title: `User account unlocked for ${user.username}`,
      description: "Admin unlocked user account",
      metadata: { user_id: id },
    });

    revalidatePath("/admin/employee");
    await emitSyncEvent({
      tenantId: currentUser.tenant_id,
      entityType: "employee",
      entityId: id,
      action: "upsert",
      actorUserId: currentUser.id,
    });

    return Result.ok({ success: true });
  } catch (error: any) {
    console.error("Failed to unlock user:", error);
    return Result.fail(error?.message || "Failed to unlock user");
  }
}

export async function getUser(userId: string): Promise<Result<any>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser) return Result.fail("Unauthorized");
    if (currentUser.role !== "admin" && currentUser.id !== userId) {
      return Result.fail("Not authorized");
    }
    const user = await getUserFromDb(userId);
    if (!user || user.tenant_id !== currentUser.tenant_id) {
      return Result.fail("User not found");
    }

    return Result.ok(user);
  } catch (error: any) {
    console.error("Failed to fetch user:", error);
    return Result.fail(error?.message || "Failed to fetch user");
  }
}

// ──────────────────────────────────────────────────────────────
// Create / Update / Delete (strictly tenant-scoped)
// ──────────────────────────────────────────────────────────────

export async function createUser(formData: {
  username: string;
  email: string;
  firstname: string;
  lastname: string;
  phonenumber: string;
  password: string;
  role: "admin" | "member";
}): Promise<Result<{ id: string }>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.id || !currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  const tenantId = currentUser.tenant_id;

  try {
    const cleanUsername = formData.username.trim();
    const cleanEmail = formData.email.trim().toLowerCase();

    const existing = await db("users")
      .where((qb) => {
        qb.where((inner) => {
          inner
            .where("tenant_id", tenantId)
            .whereRaw("LOWER(username) = ?", [cleanUsername.toLowerCase()]);
        }).orWhereRaw("LOWER(email) = ?", [cleanEmail]);
      })
      .first("id", "email");

    if (existing) {
      return Result.fail(
        String(existing.email || "").toLowerCase() === cleanEmail
          ? "Email address already exists"
          : "Username already exists in this workspace",
      );
    }

    const passwordProblem = getPasswordProblem(formData.password, {
      username: cleanUsername,
      email: cleanEmail,
    });
    if (passwordProblem) return Result.fail(passwordProblem);

    const localId = generateId();
    const pwdHash = await hashPassword(formData.password);

    await db("users").insert({
      id: localId,
      tenant_id: tenantId,
      username: cleanUsername,
      email: cleanEmail,
      firstname: formData.firstname.trim(),
      lastname: formData.lastname.trim(),
      phonenumber: formData.phonenumber.trim(),
      role: formData.role,
      password_hash: pwdHash,
    });

    const tenantSettings = await db("settings")
      .where("tenant_id", tenantId)
      .first();

    if (!tenantSettings) {
      await db("settings")
        .insert(
          buildDefaultSettingsRow({
            userId: localId,
            tenantId,
            businessName: currentUser.tenant_name || DEFAULT_TENANT_NAME,
          }),
        )
        .catch(() => {});
    }

    await createAuditLog({
      entity_type: "user",
      entity_id: localId,
      action: "create",
      new_values: {
        username: cleanUsername,
        email: cleanEmail,
        role: formData.role,
        firstname: formData.firstname,
        lastname: formData.lastname,
        phonenumber: formData.phonenumber,
      },
    });

    if (formData.role === "admin") {
      await alertNewAdmin({
        tenantId,
        userId: localId,
        username: cleanUsername,
        addedBy: currentUser.username,
      });
    }

    await createActivityLog({
      activity_type: "user_created",
      title: `User ${cleanUsername} created`,
      description: `Admin created user with role ${formData.role}`,
      metadata: { user_id: localId },
    });

    revalidatePath("/admin/employee");
    await emitSyncEvent({
      tenantId,
      entityType: "employee",
      entityId: localId,
      action: "upsert",
      actorUserId: currentUser.id,
    });

    return Result.ok({ id: localId });
  } catch (error: any) {
    console.error("Failed to create user:", error);
    return Result.fail(error?.message || "Failed to create user");
  }
}

export async function updateUser(formData: {
  id: string;
  username?: string;
  email?: string;
  firstname?: string;
  lastname?: string;
  phonenumber?: string;
  role?: "admin" | "member";
}): Promise<Result<{ success: true }>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  const tenantId = currentUser.tenant_id;

  try {
    const fetchedUser = await getUserFromDb(formData.id);
    if (!fetchedUser || fetchedUser.tenant_id !== tenantId) {
      return Result.fail("User not found");
    }

    const updateData: any = {};
    if (formData.username !== undefined) {
      const nextUsername = formData.username.trim();
      const dupUsername = await db("users")
        .where("tenant_id", tenantId)
        .whereRaw("LOWER(username) = ?", [nextUsername.toLowerCase()])
        .whereNot("id", formData.id)
        .first("id");
      if (dupUsername) {
        return Result.fail("Username already exists in this workspace");
      }
      updateData.username = nextUsername;
    }

    if (formData.email !== undefined) {
      const nextEmail = formData.email.trim().toLowerCase();
      const dupEmail = await db("users")
        .whereRaw("LOWER(email) = ?", [nextEmail])
        .whereNot("id", formData.id)
        .first("id");
      if (dupEmail) {
        return Result.fail("Email already exists");
      }
      updateData.email = nextEmail;
    }

    if (formData.firstname !== undefined)
      updateData.firstname = formData.firstname.trim();
    if (formData.lastname !== undefined)
      updateData.lastname = formData.lastname.trim();
    if (formData.role !== undefined) updateData.role = formData.role;
    if (formData.phonenumber !== undefined)
      updateData.phonenumber = formData.phonenumber.trim();

    if (Object.keys(updateData).length > 0) {
      updateData.updated_at = new Date().toISOString();
      await db("users")
        .where({ id: formData.id, tenant_id: tenantId })
        .update(updateData);
    }

    await createAuditLog({
      entity_type: "user",
      entity_id: formData.id,
      action: "update",
      old_values: {
        username: fetchedUser.username,
        email: fetchedUser.email,
        role: fetchedUser.role,
        firstname: fetchedUser.firstname,
        lastname: fetchedUser.lastname,
      },
      new_values: {
        username: formData.username ?? fetchedUser.username,
        email: formData.email ?? fetchedUser.email,
        role: formData.role ?? fetchedUser.role,
        firstname: formData.firstname ?? fetchedUser.firstname,
        lastname: formData.lastname ?? fetchedUser.lastname,
      },
    });

    if (formData.role === "admin" && fetchedUser.role !== "admin") {
      await alertNewAdmin({
        tenantId,
        userId: formData.id,
        username: fetchedUser.username,
        addedBy: currentUser.username,
      });
    }

    await createActivityLog({
      activity_type: "user_updated",
      title: `User ${fetchedUser.username} updated`,
      description: "User profile updated",
      metadata: { user_id: formData.id },
    });

    revalidatePath(`/admin/employee/${formData.id}`);
    revalidatePath("/admin/employee");
    await emitSyncEvent({
      tenantId,
      entityType: "employee",
      entityId: formData.id,
      action: "upsert",
      actorUserId: currentUser.id,
    });

    return Result.ok({ success: true });
  } catch (error: any) {
    console.error("Failed to update user:", error);
    return Result.fail(error?.message || "Failed to update user");
  }
}

export async function setRole(
  id: string,
  role: "admin" | "member",
): Promise<Result<{ success: true }>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  try {
    const user = await getUserFromDb(id);
    if (!user || user.tenant_id !== currentUser.tenant_id) {
      return Result.fail("User not found");
    }

    await db("users")
      .where({ id, tenant_id: currentUser.tenant_id })
      .update({ role, updated_at: new Date().toISOString() });

    await createAuditLog({
      entity_type: "user",
      entity_id: id,
      action: "update",
      old_values: { role: user.role },
      new_values: { role },
    });

    if (role === "admin" && user.role !== "admin") {
      await alertNewAdmin({
        tenantId: currentUser.tenant_id,
        userId: id,
        username: user.username,
        addedBy: currentUser.username,
      });
    }

    await createActivityLog({
      activity_type: "user_role_changed",
      title: `Role changed for ${user.username}`,
      description: `Changed from ${user.role} to ${role}`,
      metadata: { user_id: id },
    });

    revalidatePath("/admin/employee");
    await emitSyncEvent({
      tenantId: currentUser.tenant_id,
      entityType: "employee",
      entityId: id,
      action: "upsert",
      actorUserId: currentUser.id,
    });

    return Result.ok({ success: true });
  } catch (error: any) {
    console.error("Failed to set role:", error);
    return Result.fail(error?.message || "Failed to set role");
  }
}

export async function removeUser(
  id: string,
): Promise<Result<{ success: true }>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  if (id === currentUser.id) {
    return Result.fail("You cannot delete your own active account.");
  }

  try {
    const user = await getUserFromDb(id);
    if (!user || user.tenant_id !== currentUser.tenant_id) {
      return Result.fail("User not found");
    }

    await db("user_sessions")
      .where({ user_id: id, tenant_id: currentUser.tenant_id })
      .del()
      .catch(() => {});
    await db("users")
      .where({ id, tenant_id: currentUser.tenant_id })
      .del();

    await createAuditLog({
      entity_type: "user",
      entity_id: id,
      action: "delete",
      old_values: {
        username: user.username,
        email: user.email,
        role: user.role,
        firstname: user.firstname,
        lastname: user.lastname,
      },
    });

    await createActivityLog({
      activity_type: "user_deleted",
      title: `User ${user.username} deleted`,
      description: "User account permanently removed",
      metadata: { user_id: id },
    });

    revalidatePath("/admin/employee");
    await emitSyncEvent({
      tenantId: currentUser.tenant_id,
      entityType: "employee",
      entityId: id,
      action: "delete",
      actorUserId: currentUser.id,
    });

    return Result.ok({ success: true });
  } catch (error: any) {
    console.error("Failed to delete user:", error);
    return Result.fail(error?.message || "Failed to delete user");
  }
}

export async function updatePassword(
  id: string,
  newPassword: string,
): Promise<Result<{ success: true }>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  try {
    const user = await getUserFromDb(id);
    if (!user || user.tenant_id !== currentUser.tenant_id) {
      return Result.fail("User not found");
    }

    const passwordProblem = getPasswordProblem(newPassword, user);
    if (passwordProblem) return Result.fail(passwordProblem);

    const pwdHash = await hashPassword(newPassword);
    await db("users")
      .where({ id, tenant_id: currentUser.tenant_id })
      .update({ password_hash: pwdHash, updated_at: new Date().toISOString() });
    await revokeUserSessions(id, {
      exceptToken:
        id === currentUser.id ? await getSessionCookieToken() : null,
    });

    await createAuditLog({
      entity_type: "user",
      entity_id: id,
      action: "update",
      old_values: { password: "[REDACTED]" },
      new_values: { password: "[CHANGED]" },
    });

    await createActivityLog({
      activity_type: "user_password_changed",
      title: `Password changed for ${user.username}`,
      description: "User password updated",
      metadata: { user_id: id },
    });

    return Result.ok({ success: true });
  } catch (error: any) {
    console.error("Failed to update password:", error);
    return Result.fail(error?.message || "Failed to update password");
  }
}

export async function removeData({
  ids,
  table,
}: DeleteDataProps): Promise<Result<{ deletedCount: number }>> {
  const isAdmin = await checkRole("admin");
  if (!isAdmin) {
    return Result.fail("Not authorized");
  }

  const currentUser = await getCurrentUser();
  if (!currentUser?.tenant_id) {
    return Result.fail("Unauthorized");
  }

  if (!REMOVABLE_TENANT_TABLES.has(table)) {
    return Result.fail("Bulk deletion is not permitted on this table.");
  }

  try {
    const result = await db(table)
      .where("tenant_id", currentUser.tenant_id)
      .whereIn("id", ids)
      .del();

    await createAuditLog({
      entity_type: table,
      entity_id: ids.join(","),
      action: "delete",
      old_values: { ids },
    });

    const tableEntityMap: Record<string, string> = {
      product_categories: "category",
      products: "product",
      customers: "customer",
      suppliers: "supplier",
      supplier_transactions: "supplier_transaction",
      inventory: "inventory",
      sales: "sale",
      notifications: "notification",
      broadcast_messages: "message",
      users: "employee",
      settings: "settings",
    };

    revalidatePath(`/admin/${table}`);
    await emitSyncEvent({
      tenantId: currentUser.tenant_id,
      entityType: (tableEntityMap[table] || table.replace(/s$/, "")) as any,
      entityId: ids.map(String).join(","),
      action: "refresh",
      actorUserId: currentUser.id,
    });

    return Result.ok({ deletedCount: result });
  } catch (error: any) {
    console.error(`Failed to delete from ${table}:`, error);
    return Result.fail(error?.message || "Failed to delete data");
  }
}
