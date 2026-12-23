import { NextResponse } from "next/server";
import db from "@/db/knex";
import { hashPassword, revokeUserSessions, verifyPassword } from "@/lib/auth";
import { HttpStatusError, withMobileAuth } from "@/lib/mobile-api";
import { recordSecurityEvent } from "@/lib/audit";
import { getPasswordProblem } from "@/lib/password-policy";
import { registerAttempt } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return withMobileAuth(req, async ({ session, tenantId, token }) => {
    const body = await req.json().catch(() => ({}));
    const currentPassword = String(body.currentPassword ?? "");
    const newPassword = String(body.newPassword ?? "");

    if (!currentPassword) {
      throw new HttpStatusError("Enter your current password.", 400);
    }
    const passwordProblem = getPasswordProblem(newPassword, session);
    if (passwordProblem) throw new HttpStatusError(passwordProblem, 400);

    const user = await db("users")
      .where({ id: session.id, tenant_id: tenantId })
      .first("id", "password_hash");

    if (!user?.password_hash) {
      throw new HttpStatusError("Account not found.", 404);
    }

    const attempt = await registerAttempt("password_change", session.id, 5);
    if (!attempt.allowed) {
      throw new HttpStatusError(
        "Too many wrong passwords. Wait 15 minutes and try again.",
        423,
      );
    }
    const valid = await verifyPassword(currentPassword, user.password_hash);
    if (!valid) {
      throw new HttpStatusError("Current password is incorrect.", 400);
    }

    await attempt.forget();

    const nextHash = await hashPassword(newPassword);
    await db("users")
      .where({ id: session.id, tenant_id: tenantId })
      .update({
        password_hash: nextHash,
        updated_at: new Date().toISOString(),
      });
    await revokeUserSessions(session.id, { exceptToken: token });

    await recordSecurityEvent({
      event: "password_changed",
      tenantId,
      userId: session.id,
      action: "update",
    });

    return NextResponse.json({ ok: true });
  });
}
