import { eq } from "drizzle-orm";
import type { ExpoSqliteDrizzleDb } from "@/db/client";
import { users } from "@/db/schema";
import type { SessionUser, TenantInfo } from "@/types/domain";
import { ApiError } from "./httpAdapter";

/** Only the server can end a session. A weak signal or a busy server cannot. */
export function isSessionRejected(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

/**
 * Read who a stored token belongs to, without checking its signature: the server
 * still checks it on every request. Returns null for a damaged or expired token.
 */
export function readStoredToken(
  token: string,
  now = Date.now(),
): { userId: string; tenantId: string } | null {
  try {
    const body = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(body)) as Record<string, unknown>;
    if (
      typeof claims.userId !== "string" ||
      typeof claims.tenantId !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp * 1000 <= now
    ) {
      return null;
    }
    return { userId: claims.userId, tenantId: claims.tenantId };
  } catch {
    return null;
  }
}

/** The signed-in person as last downloaded, for opening the app without a connection. */
export function readOfflineUser(
  db: ExpoSqliteDrizzleDb,
  userId: string,
  tenant: TenantInfo,
): SessionUser | null {
  const row = db.select().from(users).where(eq(users.id, userId)).limit(1).get();
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    firstname: row.firstname,
    lastname: row.lastname,
    phonenumber: row.phonenumber ?? undefined,
    role: row.role,
    lastLoginAt: row.lastLoginAt,
    tenantId: tenant.id,
    tenantName: tenant.name,
    tenantSlug: tenant.slug,
    twoFactorEnabled: row.twoFactorEnabled === 1,
    twoFactorMethod: row.twoFactorMethod === "sms" ? "sms" : "email",
  };
}
