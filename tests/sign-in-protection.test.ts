import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUser, loginUser, unlockUser } from "@/actions/_actions";
import {
  createTenantMemberBySuperAdmin,
  deleteTenantBySuperAdmin,
  deleteTenantMemberBySuperAdmin,
} from "@/actions/super-admin";
import { POST as mobileLogin } from "@/app/api/mobile/v1/auth/login/route";
import db from "@/db/knex";
import { COOKIE_NAME, createUserSession, registerWorkspaceAccount } from "@/lib/auth";
import { getPasswordProblem } from "@/lib/password-policy";
import { registerAttempt } from "@/lib/rate-limit";
import {
  createTwoFactorChallengeToken,
  hashOtpCode,
  issueAndSendTwoFactorCode,
} from "@/lib/security";
import { checkSignIn, checkTwoFactorCode } from "@/lib/sign-in";
import {
  createSuperAdminSession,
  ensureRootSuperAdmin,
  SUPER_ADMIN_COOKIE_NAME,
} from "@/lib/super-admin";
import { generateId } from "@/utils/generator";
import { getTestCookieJar } from "./setup";

const PASSWORD = "Correct horse 7";
const client = vi.hoisted(() => ({ address: null as string | null }));
vi.mock("@/lib/client-address", () => ({ getClientAddress: async () => client.address }));

async function openStore(username = `owner_${generateId().slice(-10)}`) {
  const code = generateId().slice(-10);
  const { tenant, user } = await registerWorkspaceAccount({
    storeName: `Sign-in ${code}`,
    slug: `sign-in-${code}`,
    username,
    email: `${code}@example.com`,
    password: PASSWORD,
  });
  return { tenant, user, username };
}

const attempt = (identifier: string, password: string, workspaceSlug?: string) =>
  checkSignIn({ identifier, password, workspaceSlug, channel: "web" });

const events = async (tenantId: string) =>
  (await db("audit_logs").where({ tenant_id: tenantId, entity_type: "security" }).orderBy("created_at")).map(
    (row) => JSON.parse(row.new_values).event,
  );

beforeEach(() => {
  client.address = null;
});

describe("wrong passwords", () => {
  it("lock the account after five, record each one and alert the admins", async () => {
    const { tenant, user, username } = await openStore();
    for (let i = 0; i < 5; i += 1) {
      expect(await attempt(username, "wrong")).toMatchObject({ status: 401 });
    }
    expect(await attempt(username, PASSWORD)).toMatchObject({ status: 423 });
    expect(await events(tenant.id)).toEqual([
      ...Array(4).fill("sign_in_failed"),
      "account_locked",
    ]);
    expect(
      await db("notifications").where({ tenant_id: tenant.id, reference_id: user.id }),
    ).toHaveLength(1);

    // The lock holds in the phone app too, with the status that it understands.
    const phone = await mobileLogin(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({ identifier: username, password: PASSWORD }),
      }),
    );
    expect(phone.status).toBe(423);

    const otherAdmin = generateId();
    await db("users").insert({
      id: otherAdmin,
      tenant_id: tenant.id,
      username: "second",
      email: `${otherAdmin}@example.com`,
      firstname: "Second",
      lastname: "Admin",
      role: "admin",
      password_hash: "x",
    });
    getTestCookieJar().set(
      COOKIE_NAME,
      await createUserSession({
        userId: otherAdmin,
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        username: "second",
        role: "admin",
      }),
    );
    expect((await unlockUser(user.id)).success).toBe(true);
    expect(await attempt(username, PASSWORD)).toMatchObject({ ok: true });
  });

  it("give the same answer for an account that does not exist", async () => {
    const { username } = await openStore();
    const unknown = `nobody_${generateId().slice(-8)}`;
    for (let i = 0; i < 6; i += 1) {
      expect(await attempt(unknown, "wrong")).toEqual(await attempt(username, "wrong"));
    }
  });

  it("count for a username that several stores use", async () => {
    const shared = `shared_${generateId().slice(-8)}`;
    const [first] = [await openStore(shared), await openStore(shared)];
    for (let i = 0; i < 5; i += 1) await attempt(shared, "wrong");
    expect(await attempt(shared, PASSWORD)).toMatchObject({ status: 423 });
    // The store's code still lets its own staff in.
    expect(await attempt(shared, PASSWORD, first.tenant.slug)).toMatchObject({ ok: true });
  });

  it("are limited for one address across accounts", async () => {
    client.address = `203.0.113.${Math.floor(Math.random() * 200)}`;
    const { username } = await openStore();
    for (let i = 0; i < 30; i += 1) await attempt(`guess_${i}_${username}`, "wrong");
    expect(await attempt(username, PASSWORD)).toMatchObject({ status: 423 });
    client.address = "198.51.100.7";
    expect(await attempt(username, PASSWORD)).toMatchObject({ ok: true });
  });

  it("count when they are sent at the same time", async () => {
    const subject = generateId();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => registerAttempt("sign_in_account", subject, 5)),
    );
    expect(results.filter(({ allowed }) => allowed).length).toBeLessThanOrEqual(5);
  });

  it("are the answer for an account without a password", async () => {
    const { user, username } = await openStore();
    await db("users").where("id", user.id).update({ password_hash: "" });
    expect(await attempt(username, "")).toMatchObject({ status: 400 });
    expect(await attempt(username, "anything")).toMatchObject({ status: 401 });
  });

  it("do not count once the right one is given", async () => {
    const { tenant, username } = await openStore();
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 4; i += 1) await attempt(username, "wrong");
      const result = await loginUser({ usernameOrEmail: username, password: PASSWORD });
      expect(result.success).toBe(true);
    }
    expect((await events(tenant.id)).filter((event) => event === "signed_in")).toHaveLength(3);
  });
});

describe("verification codes", () => {
  it("allow ten wrong tries for an account, also with new codes", async () => {
    const { tenant, user } = await openStore();
    const enter = async (code: string, codeId: string) =>
      checkTwoFactorCode({
        challengeToken: await createTwoFactorChallengeToken({
          userId: user.id,
          tenantId: tenant.id,
          codeId,
          method: "email",
        }),
        code,
        channel: "web",
      });
    const newCode = async () => {
      const id = generateId();
      await db("two_factor_codes").insert({
        id,
        tenant_id: tenant.id,
        user_id: user.id,
        code_hash: hashOtpCode("123456"),
        method: "email",
        attempts: 0,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        created_at: new Date().toISOString(),
      });
      return id;
    };

    const used = await newCode();
    expect(await enter("123456", used)).toMatchObject({ ok: true });
    expect(await enter("123456", used)).toMatchObject({ status: 400 });

    await db("auth_attempts").where("subject", user.id).del();
    for (let round = 0; round < 2; round += 1) {
      const id = await newCode();
      for (let i = 0; i < 5; i += 1) await enter("000000", id);
      expect(await enter("123456", id)).toMatchObject({ ok: false });
    }
    expect(await enter("123456", await newCode())).toMatchObject({ status: 423 });
  });

  it("are not sent more than five times in 15 minutes", async () => {
    const { tenant, user } = await openStore();
    for (let i = 0; i < 5; i += 1) await registerAttempt("code_sent", user.id, 5);
    await db("api_settings").where("tenant_id", tenant.id).del();
    const { encrypt } = await import("@/lib/encryption");
    await db("api_settings").insert({
      id: generateId(),
      tenant_id: tenant.id,
      user_id: user.id,
      smtp_host: "smtp.example.com",
      smtp_port: 587,
      smtp_user: "mail",
      smtp_password: encrypt("mail-password"),
    });
    const sent = await issueAndSendTwoFactorCode({
      ...user,
      tenant_id: tenant.id,
      two_factor_method: "email",
    });
    expect(sent.error).toMatch(/Too many verification codes/);
  });
});

describe("password rules", () => {
  it("refuse short, common and personal passwords", () => {
    expect(getPasswordProblem("Abc123!xy")).toMatch(/10 characters/);
    expect(getPasswordProblem("Password123")).toMatch(/easy to guess/);
    expect(getPasswordProblem("aaaaaaaaaaaa")).toMatch(/easy to guess/);
    expect(getPasswordProblem("ama.mensah1", { username: "Ama.Mensah1" })).toMatch(/easy/);
    expect(getPasswordProblem("é".repeat(40) + "abc")).toMatch(/72/);
    expect(getPasswordProblem(PASSWORD)).toBeNull();
  });
});

describe("the audit log", () => {
  it("cannot be changed or deleted", async () => {
    const { tenant, username } = await openStore();
    await attempt(username, "wrong");
    const log = () => db("audit_logs").where("tenant_id", tenant.id);
    await expect(log().del()).rejects.toThrow();
    await expect(log().update({ new_values: "{}" })).rejects.toThrow();
    expect(await log()).toHaveLength(1);
  });

  it("alerts the store about a new admin", async () => {
    const { tenant, user } = await openStore();
    getTestCookieJar().set(
      COOKIE_NAME,
      await createUserSession({
        userId: user.id,
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        username: user.username,
        role: "admin",
      }),
    );
    const person = {
      username: "new_admin",
      email: `${generateId()}@example.com`,
      firstname: "New",
      lastname: "Admin",
      phonenumber: "0200000000",
      role: "admin" as const,
    };
    expect((await createUser({ ...person, password: "short" })).success).toBe(false);
    expect((await createUser({ ...person, password: PASSWORD })).success).toBe(true);
    expect(
      await db("notifications")
        .where({ tenant_id: tenant.id, user_id: user.id })
        .whereLike("title", "New admin%"),
    ).toHaveLength(1);
  });

  it("outlives the people and stores that a Super Admin deletes", async () => {
    await ensureRootSuperAdmin();
    getTestCookieJar().set(
      SUPER_ADMIN_COOKIE_NAME,
      await createSuperAdminSession({
        superAdminId: "super-admin-root",
        username: "superadmin",
        email: "superadmin@example.com",
      }),
    );
    const { tenant, username } = await openStore();
    const member = await createTenantMemberBySuperAdmin({
      tenantId: tenant.id,
      username: "temp",
      email: `${generateId()}@example.com`,
      firstname: "Temp",
      lastname: "Worker",
      password: PASSWORD,
      role: "member",
    });
    expect(member.success).toBe(true);
    await attempt("temp", "wrong", tenant.slug);
    await attempt(username, "wrong");
    const removed = await deleteTenantMemberBySuperAdmin({
      tenantId: tenant.id,
      userId: member.data!.id,
    });
    expect(removed.message ?? "").toBe("");
    const deleted = await deleteTenantBySuperAdmin(tenant.id);
    expect(deleted.message ?? "").toBe("");
    expect(await db("tenants").where("id", tenant.id)).toHaveLength(0);
    expect(await events(tenant.id)).toEqual(
      expect.arrayContaining([
        "member_created",
        "sign_in_failed",
        "member_deleted",
        "store_deleted",
      ]),
    );
  });
});
