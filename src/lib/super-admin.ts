import "server-only";
import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies, headers } from "next/headers";
import db from "@/db/knex";
import { hashPassword, verifyPassword, ensureAuthSchema } from "@/lib/auth";
import { ensureSecuritySchema } from "@/lib/security";
import { ensureMultiTenantSchema } from "@/lib/tenant";
import { getJwtSigningSecretBytes, isPlaceholderSecret } from "@/lib/env-secrets";
import { generateId } from "@/utils/generator";

export const SUPER_ADMIN_COOKIE_NAME = "super_admin_session";
export const ROOT_SUPER_ADMIN_ID = "super-admin-root";

const SUPER_ADMIN_TOKEN_AUDIENCE = "inventorypro:super-admin";
const SUPER_ADMIN_SESSION_SECONDS = 12 * 60 * 60;

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_ADDRESS = 5;
/** Higher than the address limit, so one attacker cannot easily lock the owner out. */
const MAX_FAILURES_PER_ACCOUNT = 20;
const LOGIN_HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

export interface SuperAdminSession {
  id: string;
  username: string;
  email: string;
  fullname: string;
  last_login_at?: string | null;
}

const globalForSuperAdmin = globalThis as typeof globalThis & {
  __inventoryProSuperAdminSchemaPromise?: Promise<void> | null;
};

async function ensurePlatformSettingsTable(): Promise<void> {
  const hasPlatformSettings = await db.schema.hasTable("platform_settings");
  if (!hasPlatformSettings) {
    await db.schema.createTable("platform_settings", (table) => {
      table.string("key", 100).primary();
      table.text("value").nullable();
      table.string("updated_by_super_admin_id", 64).nullable();
      table.timestamp("updated_at").nullable();
    });
  }
}

async function ensureSuperAdminSecurityTables(): Promise<void> {
  if (!(await db.schema.hasTable("super_admin_sessions"))) {
    await db.schema.createTable("super_admin_sessions", (table) => {
      table.string("id", 64).primary();
      table.string("super_admin_id", 64).notNullable().index();
      table.string("token_hash", 64).notNullable().unique();
      table.timestamp("created_at").notNullable();
      table.timestamp("expires_at").notNullable();
      table.timestamp("revoked_at").nullable();
    });
  }
  if (!(await db.schema.hasTable("super_admin_login_attempts"))) {
    await db.schema.createTable("super_admin_login_attempts", (table) => {
      table.string("id", 64).primary();
      table.string("account", 255).notNullable();
      table.string("ip_address", 64).notNullable();
      table.integer("succeeded").notNullable().defaultTo(0);
      table.timestamp("created_at").notNullable().index();
    });
  }
}

export function getConfiguredSuperAdminSeedPassword(): {
  password: string | null;
  hasExplicitEnv: boolean;
} {
  const isProduction = process.env.NODE_ENV === "production";
  const rawEnv = process.env.SUPER_ADMIN_PASSWORD || "";
  const validExplicit =
    Boolean(rawEnv.trim()) &&
    (!isProduction || (!isPlaceholderSecret(rawEnv) && rawEnv.trim().length >= 8));

  if (validExplicit) {
    return { password: rawEnv, hasExplicitEnv: true };
  }

  if (isProduction) {
    return { password: null, hasExplicitEnv: false };
  }

  return { password: "SuperAdmin123!", hasExplicitEnv: false };
}

async function initSuperAdminSchema(): Promise<void> {
  await ensureAuthSchema();
  await ensureMultiTenantSchema();
  if (await db.schema.hasTable("users")) {
    await ensureSecuritySchema();
  }

  const hasTable = await db.schema.hasTable("super_admins");
  if (!hasTable) {
    await db.schema.createTable("super_admins", (table) => {
      table.string("id", 64).primary();
      table.string("username", 100).notNullable().unique();
      table.string("email", 255).notNullable().unique();
      table.string("password_hash", 255).notNullable();
      table.string("fullname", 150).notNullable().defaultTo("Platform Super Admin");
      table.timestamp("last_login_at").nullable();
      table.timestamps(true, true);
    });
  }

  await ensurePlatformSettingsTable();
  await ensureSuperAdminSecurityTables();

  const envMobileUrl = process.env.MOBILE_API_BASE_URL?.trim();
  if (envMobileUrl) {
    const existingPlatformUrl = await db("platform_settings")
      .where("key", "mobile_server_url")
      .first("key");
    if (!existingPlatformUrl) {
      try {
        const normalizedEnvUrl = normalizePlatformServerUrl(envMobileUrl);
        if (normalizedEnvUrl) {
          await db("platform_settings").insert({
            key: "mobile_server_url",
            value: normalizedEnvUrl,
            updated_by_super_admin_id: ROOT_SUPER_ADMIN_ID,
            updated_at: new Date().toISOString(),
          });
        }
      } catch {
        // ignore invalid env fallback during schema bootstrap
      }
    }
  }

  const configuredEmail = (
    process.env.SUPER_ADMIN_EMAIL?.trim() || "superadmin@inventorypro.app"
  ).toLowerCase();
  const configuredUsername =
    process.env.SUPER_ADMIN_USERNAME?.trim() || "superadmin";
  const { password: configuredPassword, hasExplicitEnv: hasExplicitPasswordEnv } =
    getConfiguredSuperAdminSeedPassword();

  const existing = await db("super_admins")
    .where("id", ROOT_SUPER_ADMIN_ID)
    .orWhereRaw("LOWER(email) = ?", [configuredEmail])
    .orWhereRaw("LOWER(username) = ?", [configuredUsername.toLowerCase()])
    .first();

  if (!existing) {
    if (!configuredPassword) {
      // Production with no valid SUPER_ADMIN_PASSWORD configured:
      // do not seed a static default credential; operator must claim first-run setup
      // or configure SUPER_ADMIN_PASSWORD in the runtime environment.
      return;
    }
    const anySuperAdmin = await db("super_admins").first("id");
    if (!anySuperAdmin) {
      const passwordHash = await hashPassword(configuredPassword);
      await db("super_admins").insert({
        id: ROOT_SUPER_ADMIN_ID,
        username: configuredUsername,
        email: configuredEmail,
        password_hash: passwordHash,
        fullname: "Platform Super Admin",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
    return;
  }

  // Keep seeded root super admin aligned if env overrides were updated
  if (existing.id === ROOT_SUPER_ADMIN_ID) {
    const updates: Record<string, any> = {};
    if (process.env.SUPER_ADMIN_EMAIL?.trim() && existing.email !== configuredEmail) {
      updates.email = configuredEmail;
    }
    if (
      process.env.SUPER_ADMIN_USERNAME?.trim() &&
      existing.username !== configuredUsername
    ) {
      updates.username = configuredUsername;
    }
    if (hasExplicitPasswordEnv && configuredPassword) {
      const matches = await verifyPassword(
        configuredPassword,
        String(existing.password_hash || ""),
      ).catch(() => false);
      if (!matches) {
        updates.password_hash = await hashPassword(configuredPassword);
      }
    }
    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date().toISOString();
      await db("super_admins").where("id", existing.id).update(updates);
      if (updates.password_hash) {
        await revokeSuperAdminSessions(String(existing.id));
      }
    }
  }
}

export async function ensureSuperAdminSchema(): Promise<void> {
  if (globalForSuperAdmin.__inventoryProSuperAdminSchemaPromise) {
    return globalForSuperAdmin.__inventoryProSuperAdminSchemaPromise;
  }
  globalForSuperAdmin.__inventoryProSuperAdminSchemaPromise =
    initSuperAdminSchema().catch((err) => {
      globalForSuperAdmin.__inventoryProSuperAdminSchemaPromise = null;
      console.error("Failed to initialize super_admins schema:", err);
      throw err;
    });
  return globalForSuperAdmin.__inventoryProSuperAdminSchemaPromise;
}

/**
 * The claim form is public, so in production its first visitor would own the
 * platform. There the account comes from SUPER_ADMIN_PASSWORD only.
 */
export function isSuperAdminClaimAllowed(): boolean {
  return process.env.NODE_ENV !== "production";
}

export async function getSuperAdminBootstrapState(): Promise<{
  bootstrapRequired: boolean;
  claimAllowed: boolean;
  hasExplicitPasswordEnv: boolean;
}> {
  await ensureSuperAdminSchema();
  const anyAdmin = await db("super_admins").first("id");
  const { hasExplicitEnv } = getConfiguredSuperAdminSeedPassword();
  return {
    bootstrapRequired: !anyAdmin,
    claimAllowed: isSuperAdminClaimAllowed(),
    hasExplicitPasswordEnv: hasExplicitEnv,
  };
}

const MOBILE_SERVER_URL_KEY = "mobile_server_url";

export function normalizePlatformServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      "Enter a valid server URL starting with http:// or https://.",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Server URL must start with http:// or https://.");
  }
  const cleanPath =
    parsed.pathname && parsed.pathname !== "/"
      ? parsed.pathname.replace(/\/+$/, "")
      : "";
  return `${parsed.origin}${cleanPath}`;
}

export async function getPlatformMobileConfig(): Promise<{
  serverUrl: string;
  configuredBySuperAdmin: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}> {
  let row: any = null;
  try {
    row = await db("platform_settings as ps")
      .leftJoin("super_admins as sa", "ps.updated_by_super_admin_id", "sa.id")
      .select("ps.value", "ps.updated_at", "sa.username as updated_by_username")
      .where("ps.key", MOBILE_SERVER_URL_KEY)
      .first();
  } catch {
    await ensurePlatformSettingsTable().catch(() => {});
    row = await db("platform_settings")
      .select("value", "updated_at")
      .where("key", MOBILE_SERVER_URL_KEY)
      .first()
      .catch(() => null);
  }

  const savedValue = typeof row?.value === "string" ? row.value.trim() : "";
  if (savedValue) {
    return {
      serverUrl: savedValue.replace(/\/+$/, ""),
      configuredBySuperAdmin: true,
      updatedAt: row?.updated_at ? String(row.updated_at) : null,
      updatedBy: row?.updated_by_username
        ? String(row.updated_by_username)
        : null,
    };
  }

  const envFallback =
    process.env.MOBILE_API_BASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    "";

  return {
    serverUrl: envFallback.replace(/\/+$/, ""),
    configuredBySuperAdmin: false,
    updatedAt: null,
    updatedBy: null,
  };
}

export async function setPlatformMobileServerUrl(
  rawUrl: string,
  superAdminId: string,
): Promise<{
  serverUrl: string;
  configuredBySuperAdmin: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}> {
  await ensureSuperAdminSchema();
  const normalized = normalizePlatformServerUrl(rawUrl);
  const nowIso = new Date().toISOString();

  const existing = await db("platform_settings")
    .where("key", MOBILE_SERVER_URL_KEY)
    .first("key");

  if (!normalized) {
    if (existing) {
      await db("platform_settings")
        .where("key", MOBILE_SERVER_URL_KEY)
        .del();
    }
    return getPlatformMobileConfig();
  }

  if (existing) {
    await db("platform_settings")
      .where("key", MOBILE_SERVER_URL_KEY)
      .update({
        value: normalized,
        updated_by_super_admin_id: superAdminId,
        updated_at: nowIso,
      });
  } else {
    await db("platform_settings").insert({
      key: MOBILE_SERVER_URL_KEY,
      value: normalized,
      updated_by_super_admin_id: superAdminId,
      updated_at: nowIso,
    });
  }

  return getPlatformMobileConfig();
}

function hashSuperAdminToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Sign a Super Admin token and record it, so that it can be revoked. */
export async function createSuperAdminSession(payload: {
  superAdminId: string;
  username: string;
  email: string;
}): Promise<string> {
  const token = await new SignJWT({
    ...payload,
    scope: "super_admin",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(SUPER_ADMIN_TOKEN_AUDIENCE)
    .setJti(generateId())
    .setIssuedAt()
    .setExpirationTime(`${SUPER_ADMIN_SESSION_SECONDS}s`)
    .sign(getJwtSigningSecretBytes());

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  await db("super_admin_sessions").where("expires_at", "<", nowIso).del();
  await db("super_admin_sessions").insert({
    id: generateId(),
    super_admin_id: payload.superAdminId,
    token_hash: hashSuperAdminToken(token),
    created_at: nowIso,
    expires_at: new Date(now + SUPER_ADMIN_SESSION_SECONDS * 1000).toISOString(),
  });
  return token;
}

export async function revokeSuperAdminSessions(
  superAdminId: string,
): Promise<void> {
  await db("super_admin_sessions")
    .where("super_admin_id", superAdminId)
    .whereNull("revoked_at")
    .update({ revoked_at: new Date().toISOString() });
}

export async function revokeCurrentSuperAdminSession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SUPER_ADMIN_COOKIE_NAME)?.value;
  if (!token) return;
  await db("super_admin_sessions")
    .where("token_hash", hashSuperAdminToken(token))
    .whereNull("revoked_at")
    .update({ revoked_at: new Date().toISOString() });
}

async function getClientAddress(): Promise<string> {
  const requestHeaders = await headers();
  const address =
    requestHeaders.get("x-real-ip") ||
    requestHeaders.get("x-forwarded-for")?.split(",")[0] ||
    "unknown";
  return address.trim().slice(0, 64);
}

/**
 * Record a sign-in attempt as failed before the password is checked, so that
 * parallel guesses are counted too. Mark it with `markSuperAdminLoginSucceeded`.
 */
export async function registerSuperAdminLoginAttempt(
  account: string,
): Promise<{ attemptId: string; blocked: boolean }> {
  const attemptId = generateId();
  const ipAddress = await getClientAddress();
  const accountKey = account.slice(0, 255);
  const now = Date.now();
  const windowStart = new Date(now - LOGIN_WINDOW_MS).toISOString();

  await db("super_admin_login_attempts")
    .where("created_at", "<", new Date(now - LOGIN_HISTORY_MS).toISOString())
    .del();
  await db("super_admin_login_attempts").insert({
    id: attemptId,
    account: accountKey,
    ip_address: ipAddress,
    succeeded: 0,
    created_at: new Date(now).toISOString(),
  });

  const countFailures = async (column: "account" | "ip_address", value: string) => {
    const row = await db("super_admin_login_attempts")
      .where({ [column]: value, succeeded: 0 })
      .andWhere("created_at", ">=", windowStart)
      .count({ total: "id" })
      .first();
    return Number(row?.total ?? 0);
  };

  const [fromAddress, onAccount] = await Promise.all([
    countFailures("ip_address", ipAddress),
    countFailures("account", accountKey),
  ]);
  const blocked =
    fromAddress > MAX_FAILURES_PER_ADDRESS ||
    onAccount > MAX_FAILURES_PER_ACCOUNT;
  if (blocked) {
    console.warn("[security] Super Admin sign-in blocked after repeated failures.", {
      ipAddress,
      fromAddress,
      onAccount,
    });
  }
  return { attemptId, blocked };
}

export async function markSuperAdminLoginSucceeded(
  attemptId: string,
): Promise<void> {
  await db("super_admin_login_attempts")
    .where("id", attemptId)
    .update({ succeeded: 1 });
}

export async function verifySuperAdminJWT(token: string): Promise<{
  superAdminId: string;
  username: string;
  email: string;
  scope: "super_admin";
  exp?: number;
} | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSigningSecretBytes(), {
      algorithms: ["HS256"],
      audience: SUPER_ADMIN_TOKEN_AUDIENCE,
    });
    if (payload?.scope !== "super_admin" || typeof payload?.superAdminId !== "string") {
      return null;
    }
    return payload as unknown as {
      superAdminId: string;
      username: string;
      email: string;
      scope: "super_admin";
      exp?: number;
    };
  } catch {
    return null;
  }
}

export async function setSuperAdminCookie(token: string) {
  const cookieStore = await cookies();
  cookieStore.set(SUPER_ADMIN_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SUPER_ADMIN_SESSION_SECONDS,
  });
}

export async function removeSuperAdminCookie() {
  const cookieStore = await cookies();
  cookieStore.delete(SUPER_ADMIN_COOKIE_NAME);
}

export async function getSuperAdminSession(): Promise<SuperAdminSession | null> {
  await ensureSuperAdminSchema();

  const cookieStore = await cookies();
  const token = cookieStore.get(SUPER_ADMIN_COOKIE_NAME)?.value;
  if (!token) return null;

  const decoded = await verifySuperAdminJWT(token);
  if (!decoded?.superAdminId) return null;

  const activeSession = await db("super_admin_sessions")
    .where({
      super_admin_id: decoded.superAdminId,
      token_hash: hashSuperAdminToken(token),
    })
    .whereNull("revoked_at")
    .andWhere("expires_at", ">", new Date().toISOString())
    .first("id");
  if (!activeSession) return null;

  const row = await db("super_admins")
    .select("id", "username", "email", "fullname", "last_login_at")
    .where("id", decoded.superAdminId)
    .first();

  if (!row) return null;

  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email),
    fullname: String(row.fullname || "Platform Super Admin"),
    last_login_at: row.last_login_at ? String(row.last_login_at) : null,
  };
}
