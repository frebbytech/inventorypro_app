/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import db from "@/db/knex";
import { recordSecurityEvent } from "@/lib/audit";
import { verifyPassword } from "@/lib/auth";
import { getClientAddress } from "@/lib/client-address";
import { ATTEMPT_WINDOW_MS, clearAttempts, registerAttempt } from "@/lib/rate-limit";
import { hashOtpCode, verifyTwoFactorChallengeToken } from "@/lib/security";
import { alertStoreAdmins } from "@/lib/security-alerts";
import {
  DEFAULT_TENANT_ID,
  DEFAULT_TENANT_NAME,
  DEFAULT_TENANT_SLUG,
  normalizeTenantAccessMode,
} from "@/lib/tenant";

export type SignInChannel = "web" | "mobile";

export type SignInResult =
  | { ok: true; user: any; tenantId: string; tenantSlug: string; tenantName: string }
  | { ok: false; status: number; message: string };

const MAX_FAILURES_PER_ACCOUNT = 5;
/** Higher, because all tills in a store often share one address. */
const MAX_FAILURES_PER_ADDRESS = 30;
const MAX_FAILED_CODES = 10;
const MAX_FAILURES_PER_CODE = 5;

const WRONG_CREDENTIALS = "Invalid username or password.";
const TOO_MANY_ATTEMPTS =
  "Too many failed sign-in attempts. Wait 15 minutes and try again, or ask an admin to unlock your account.";

/** Compared when no account matches, so that the answer takes as long as for a real one. */
const UNUSED_HASH = "$2b$12$UliO84A02jpFHPu7Rc6TUuYlW/Gdush9MnlPaq0WgaQ6pszJvGiz.";

const refuse = (status: number, message: string): SignInResult => ({
  ok: false,
  status,
  message,
});

function usersWithTenant() {
  return db("users as u")
    .leftJoin("tenants as t", "u.tenant_id", "t.id")
    .select(
      "u.*",
      "t.name as tenant_name",
      "t.slug as tenant_slug",
      "t.status as tenant_status",
      "t.access_mode as tenant_access_mode",
    );
}

function accountKey(identifier: string, workspaceSlug?: string): string {
  return workspaceSlug ? `${identifier}@@${workspaceSlug}` : identifier;
}

/** Let someone try again right away, after an admin unlocked them or set a new password. */
export async function clearSignInFailures(userId: string): Promise<void> {
  const user = await usersWithTenant().where("u.id", userId).first();
  if (!user) return;
  const names = [user.username, user.email]
    .filter(Boolean)
    .map((name) => String(name).toLowerCase());
  await clearAttempts(
    "sign_in_account",
    names.flatMap((name) => [
      accountKey(name),
      accountKey(name, String(user.tenant_slug ?? "").toLowerCase()),
    ]),
  );
  await clearAttempts("code_entered", [userId]);
  await clearAttempts("code_sent", [userId]);
}

/** What stops an account that proved its password from using this app. */
function findStoreRestriction(user: any, channel: SignInChannel): SignInResult | null {
  if (user.tenant_status === "suspended") {
    return refuse(
      403,
      "This store workspace is currently suspended. Contact your Super Admin.",
    );
  }
  const accessMode = normalizeTenantAccessMode(user.tenant_access_mode);
  if (channel === "web" && accessMode === "mobile_only") {
    return refuse(
      403,
      "This workspace is restricted to Mobile App access only. Sign in on the InventoryPro mobile app or contact your Super Admin.",
    );
  }
  if (channel === "mobile" && accessMode === "web_only") {
    return refuse(
      403,
      "This workspace is restricted to Web Only access. Sign in via the web dashboard or contact your Super Admin.",
    );
  }
  return null;
}

function accept(user: any): SignInResult {
  return {
    ok: true,
    user,
    tenantId: String(user.tenant_id || DEFAULT_TENANT_ID),
    tenantSlug: String(user.tenant_slug || DEFAULT_TENANT_SLUG),
    tenantName: String(user.tenant_name || DEFAULT_TENANT_NAME),
  };
}

/** Write down a wrong password, and lock and report the account at the last allowed one. */
async function recordFailedSignIn(
  users: any[],
  failures: number,
  channel: SignInChannel,
): Promise<void> {
  const locked = failures >= MAX_FAILURES_PER_ACCOUNT;
  if (users.length === 0) {
    console.warn("[security] Failed sign-in for an unknown account.", { channel, failures });
  }
  for (const user of users) {
    const tenantId = String(user.tenant_id || DEFAULT_TENANT_ID);
    await db("users")
      .where("id", user.id)
      .update({
        failed_login_attempts: failures,
        ...(locked
          ? { locked_until: new Date(Date.now() + ATTEMPT_WINDOW_MS).toISOString() }
          : {}),
      });
    await recordSecurityEvent({
      event: locked ? "account_locked" : "sign_in_failed",
      tenantId,
      userId: user.id,
      details: { username: user.username, channel, failures },
    });
    if (locked) {
      await alertStoreAdmins({
        tenantId,
        title: "Account locked after failed sign-ins",
        message: `${user.username} cannot sign in for 15 minutes, after ${failures} wrong passwords. If this was not ${user.username}, give the account a new password.`,
        subjectId: String(user.id),
      });
    }
  }
}

/**
 * Check a username and password for the web and the mobile app. Until the password is
 * right, the answer does not show whether the account exists.
 */
export async function checkSignIn(input: {
  identifier: string;
  password: string;
  workspaceSlug?: string;
  channel: SignInChannel;
}): Promise<SignInResult> {
  const identifier = input.identifier.trim().toLowerCase();
  const workspaceSlug = input.workspaceSlug?.trim().toLowerCase() || undefined;
  if (!identifier || !input.password) {
    return refuse(400, "Username/email and password are required.");
  }

  const address = await getClientAddress();
  const onAddress = address
    ? await registerAttempt("sign_in_address", address, MAX_FAILURES_PER_ADDRESS)
    : null;
  if (onAddress && !onAddress.allowed) {
    console.warn("[security] Sign-in blocked for an address after repeated failures.", {
      address,
    });
    return refuse(423, TOO_MANY_ATTEMPTS);
  }
  const key = accountKey(identifier, workspaceSlug);
  const onAccount = await registerAttempt("sign_in_account", key, MAX_FAILURES_PER_ACCOUNT);
  if (!onAccount.allowed) return refuse(423, TOO_MANY_ATTEMPTS);

  let query = usersWithTenant().where((qb) => {
    qb.whereRaw("LOWER(u.username) = ?", [identifier]).orWhereRaw(
      "LOWER(u.email) = ?",
      [identifier],
    );
  });
  if (workspaceSlug) query = query.andWhereRaw("LOWER(t.slug) = ?", [workspaceSlug]);
  const candidates: any[] = await query;

  const matched: any[] = [];
  for (const candidate of candidates) {
    if (
      candidate.password_hash &&
      (await verifyPassword(input.password, candidate.password_hash))
    ) {
      matched.push(candidate);
    }
  }
  if (candidates.length === 0) await verifyPassword(input.password, UNUSED_HASH);

  if (matched.length === 0) {
    await recordFailedSignIn(candidates, onAccount.count, input.channel);
    return refuse(401, WRONG_CREDENTIALS);
  }

  await onAddress?.forget();
  await clearAttempts("sign_in_account", [key]);
  if (matched.length > 1) {
    return refuse(
      409,
      "Multiple workspaces use this username. Enter your Workspace Code or sign in with your email address.",
    );
  }

  const user = matched[0];
  await db("users")
    .where("id", user.id)
    .update({ failed_login_attempts: 0, locked_until: null });
  return findStoreRestriction(user, input.channel) ?? accept(user);
}

/** Check the code from an email or SMS, which can be used once. */
export async function checkTwoFactorCode(input: {
  challengeToken: string;
  code: string;
  channel: SignInChannel;
}): Promise<SignInResult> {
  const parsed = await verifyTwoFactorChallengeToken(input.challengeToken);
  if (!parsed) return refuse(401, "Verification session expired. Please sign in again.");

  const code = input.code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) return refuse(400, "Enter the 6-digit verification code.");

  // Counted for the account, because every new code would bring new tries otherwise.
  const attempt = await registerAttempt("code_entered", parsed.userId, MAX_FAILED_CODES);
  if (!attempt.allowed) {
    return refuse(423, "Too many incorrect codes. Wait 15 minutes and sign in again.");
  }

  const nowIso = new Date().toISOString();
  const challenge = await db("two_factor_codes")
    .where({ id: parsed.codeId, user_id: parsed.userId, tenant_id: parsed.tenantId })
    .first();
  if (
    !challenge ||
    challenge.consumed_at ||
    new Date(challenge.expires_at) <= new Date() ||
    Number(challenge.attempts ?? 0) >= MAX_FAILURES_PER_CODE
  ) {
    return refuse(
      400,
      "This verification code is no longer valid. Request a new code or sign in again.",
    );
  }

  if (hashOtpCode(code) !== challenge.code_hash) {
    await db("two_factor_codes").where({ id: challenge.id }).increment("attempts", 1);
    await recordSecurityEvent({
      event: "wrong_verification_code",
      tenantId: parsed.tenantId,
      userId: parsed.userId,
      details: { channel: input.channel, failures: attempt.count },
    });
    if (attempt.count === MAX_FAILED_CODES) {
      await alertStoreAdmins({
        tenantId: parsed.tenantId,
        title: "Repeated wrong verification codes",
        message:
          "Someone who knows an employee's password entered 10 wrong verification codes. Give that account a new password.",
        subjectId: parsed.userId,
      });
    }
    return refuse(400, "Invalid verification code.");
  }

  const user = await usersWithTenant().where("u.id", parsed.userId).first();
  if (!user) return refuse(401, "Verification session expired. Please sign in again.");
  const restriction = findStoreRestriction(user, input.channel);
  if (restriction) return restriction;

  const used = await db("two_factor_codes")
    .where({ id: challenge.id })
    .whereNull("consumed_at")
    .update({ consumed_at: nowIso });
  if (used !== 1) {
    return refuse(
      400,
      "This verification code is no longer valid. Request a new code or sign in again.",
    );
  }
  await clearAttempts("code_entered", [parsed.userId]);
  return accept(user);
}

/** The account that asks for a new code, after it proved its password. */
export async function findUserForNewCode(
  challengeToken: string,
  channel: SignInChannel,
): Promise<SignInResult> {
  const parsed = await verifyTwoFactorChallengeToken(challengeToken);
  if (!parsed) return refuse(401, "Verification session expired. Please sign in again.");
  const user = await usersWithTenant().where("u.id", parsed.userId).first();
  if (!user?.two_factor_enabled) {
    return refuse(400, "Two-factor authentication is not active for this account.");
  }
  return findStoreRestriction(user, channel) ?? accept(user);
}

/** Note the time of a completed sign-in on the account and in the audit log. */
export async function recordSuccessfulSignIn(
  user: any,
  tenantId: string,
  channel: SignInChannel,
): Promise<void> {
  await db("users")
    .where("id", user.id)
    .update({ last_login_at: new Date().toISOString() });
  await recordSecurityEvent({
    event: "signed_in",
    tenantId,
    userId: user.id,
    details: { username: user.username, channel },
  });
}
