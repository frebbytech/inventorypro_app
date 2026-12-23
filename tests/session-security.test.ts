import { beforeAll, describe, expect, it } from "vitest";
import { claimInitialSuperAdmin, loginSuperAdmin, logoutSuperAdmin } from "@/actions/super-admin";
import db from "@/db/knex";
import {
  COOKIE_NAME,
  createUserSession,
  getAuthSession,
  getBearerAuthSession,
  registerWorkspaceAccount,
  renewUserSession,
  revokeSessionToken,
  revokeUserSessions,
  verifyJWT,
  type SessionTokenPayload,
} from "@/lib/auth";
import { createTwoFactorChallengeToken, ensureSecuritySchema } from "@/lib/security";
import {
  createSuperAdminSession,
  ensureSuperAdminSchema,
  getSuperAdminSession,
  SUPER_ADMIN_COOKIE_NAME,
} from "@/lib/super-admin";
import { generateId } from "@/utils/generator";
import { clearTestCookieJar, getTestCookieJar } from "./setup";

async function createStoreOwner(): Promise<SessionTokenPayload> {
  const suffix = generateId("sess").slice(-8);
  const { tenant, user } = await registerWorkspaceAccount({
    storeName: `Session Store ${suffix}`,
    username: `session_${suffix}`,
    email: `session_${suffix}@example.com`,
    password: "Password123!",
  });
  return {
    userId: user.id,
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    username: user.username,
    role: "admin",
  };
}

function signedInUserId(token: string): Promise<string | undefined> {
  return getBearerAuthSession(
    new Request("http://localhost/api/mobile/v1/products", {
      headers: { Authorization: `Bearer ${token}` },
    }),
  ).then((auth) => auth?.session.id);
}

describe("store sessions", () => {
  beforeAll(async () => {
    await ensureSecuritySchema();
  });

  it("does not accept a two-factor challenge as a signed-in session", async () => {
    const owner = await createStoreOwner();
    const challenge = await createTwoFactorChallengeToken({
      codeId: "code-1",
      userId: owner.userId,
      tenantId: owner.tenantId,
      method: "email",
    });

    expect(await verifyJWT(challenge)).toBeNull();
    expect(await signedInUserId(challenge)).toBeUndefined();
    getTestCookieJar().set(COOKIE_NAME, challenge);
    expect(await getAuthSession()).toBeNull();
  });

  it("does not accept a Super Admin token as a store session", async () => {
    await ensureSuperAdminSchema();
    const token = await createSuperAdminSession({
      superAdminId: "super-admin-root",
      username: "superadmin",
      email: "superadmin@example.com",
    });
    expect(await verifyJWT(token)).toBeNull();
  });

  it("stores only a hash of the token", async () => {
    const owner = await createStoreOwner();
    const token = await createUserSession(owner);
    const rows = await db("user_sessions").where("user_id", owner.userId);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("refuses a token whose session record is missing", async () => {
    const owner = await createStoreOwner();
    const token = await createUserSession(owner);
    expect(await signedInUserId(token)).toBe(owner.userId);

    await db("user_sessions").where("user_id", owner.userId).del();
    expect(await signedInUserId(token)).toBeUndefined();
  });

  it("keeps a revoked token revoked after the user signs in again", async () => {
    const owner = await createStoreOwner();
    const stolen = await createUserSession(owner);
    await revokeSessionToken(owner.userId, stolen);
    const fresh = await createUserSession(owner);

    expect(await signedInUserId(stolen)).toBeUndefined();
    expect(await signedInUserId(fresh)).toBe(owner.userId);
  });

  it("renews one session without signing out other devices", async () => {
    const owner = await createStoreOwner();
    const phone = await createUserSession(owner, { type: "mobile" });
    const browser = await createUserSession(owner);
    const renewed = await renewUserSession(browser, owner);

    expect(await signedInUserId(renewed.token)).toBe(owner.userId);
    expect(await signedInUserId(phone)).toBe(owner.userId);
  });

  it("ends every other session but keeps the current one", async () => {
    const owner = await createStoreOwner();
    const other = await createUserSession(owner);
    const current = await createUserSession(owner);
    await revokeUserSessions(owner.userId, { exceptToken: current });

    expect(await signedInUserId(other)).toBeUndefined();
    expect(await signedInUserId(current)).toBe(owner.userId);
  });
});

describe("Super Admin sign-in", () => {
  beforeAll(async () => {
    await ensureSuperAdminSchema();
  });

  it("ends the session on the server when signing out", async () => {
    const admin = await db("super_admins").first("id", "username", "email");
    const token = await createSuperAdminSession({
      superAdminId: admin.id,
      username: admin.username,
      email: admin.email,
    });
    getTestCookieJar().set(SUPER_ADMIN_COOKIE_NAME, token);
    expect((await getSuperAdminSession())?.id).toBe(admin.id);

    await logoutSuperAdmin();
    getTestCookieJar().set(SUPER_ADMIN_COOKIE_NAME, token);
    expect(await getSuperAdminSession()).toBeNull();
  });

  it("blocks even the right password after repeated failures", async () => {
    clearTestCookieJar();
    await db("super_admin_login_attempts").del();
    const { username } = await db("super_admins").first("username");
    const signIn = (password: string) =>
      loginSuperAdmin({ identifier: username, password });

    expect((await signIn("SuperAdmin123!")).success).toBe(true);
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await signIn("wrong-password")).success).toBe(false);
    }
    expect((await signIn("SuperAdmin123!")).success).toBe(false);

    await db("super_admin_login_attempts").del();
    expect((await signIn("SuperAdmin123!")).success).toBe(true);
  });

  it("does not let a claim replace an existing account", async () => {
    const claim = await claimInitialSuperAdmin({
      username: "intruder",
      email: "intruder@example.com",
      password: "StrongOperatorPass#2026!",
    });
    expect(claim.success).toBe(false);
  });
});
