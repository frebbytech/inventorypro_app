import { NextResponse } from "next/server";
import { createUserSession, seedInitialAdmin } from "@/lib/auth";
import {
  createTwoFactorChallengeToken,
  issueAndSendTwoFactorCode,
} from "@/lib/security";
import { checkSignIn, recordSuccessfulSignIn } from "@/lib/sign-in";
import {
  getTenantStoreProfile,
  mapSessionUserToMobile,
  sanitizeMobileServerError,
  sanitizeServerMessage,
} from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    await seedInitialAdmin();

    const body = await req.json().catch(() => ({}));
    const signIn = await checkSignIn({
      identifier: String(body.identifier ?? body.usernameOrEmail ?? ""),
      password: String(body.password ?? ""),
      workspaceSlug: body.workspaceSlug ? String(body.workspaceSlug) : undefined,
      channel: "mobile",
    });
    if (!signIn.ok) {
      return NextResponse.json({ error: signIn.message }, { status: signIn.status });
    }
    const { user, tenantId, tenantSlug, tenantName } = signIn;

    if (Boolean(user.two_factor_enabled)) {
      const dispatch = await issueAndSendTwoFactorCode({
        ...user,
        tenant_id: tenantId,
      });
      if (!dispatch.success || !dispatch.codeId) {
        return NextResponse.json(
          {
            error: sanitizeServerMessage(
              dispatch.error,
              "Unable to send the two-factor verification code. Please try again or contact your administrator.",
            ),
            code: "VALIDATION_ERROR",
          },
          { status: 400 },
        );
      }

      const challengeToken = await createTwoFactorChallengeToken({
        userId: user.id,
        tenantId,
        codeId: dispatch.codeId,
        method: dispatch.method,
      });

      return NextResponse.json({
        twoFactorRequired: true,
        challengeToken,
        method: dispatch.method,
        maskedTarget: dispatch.maskedTarget || "",
      });
    }

    const nowIso = new Date().toISOString();
    const expiresAt = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const role = user.role === "admin" ? "admin" : "member";

    const token = await createUserSession(
      { userId: user.id, tenantId, tenantSlug, username: user.username, role },
      {
        name: body.deviceName || "InventoryPro Mobile",
        type: body.deviceType || "mobile",
        operatingSystem: body.operatingSystem || "Mobile App",
      },
    );

    await recordSuccessfulSignIn(user, tenantId, "mobile");

    const sessionUser = {
      id: user.id,
      tenant_id: tenantId,
      tenant_name: tenantName,
      tenant_slug: tenantSlug,
      username: user.username,
      email: user.email || "",
      firstname: user.firstname || "",
      lastname: user.lastname || "",
      phonenumber: user.phonenumber || "",
      role: role as "admin" | "member",
      last_login_at: nowIso,
    };
    const store = await getTenantStoreProfile(tenantId, sessionUser);

    return NextResponse.json({
      token,
      expiresAt,
      user: mapSessionUserToMobile(sessionUser, {
        twoFactorEnabled: Boolean(user.two_factor_enabled),
        twoFactorMethod: user.two_factor_method === "sms" ? "sms" : "email",
      }),
      store,
      tenant: { id: tenantId, name: tenantName, slug: tenantSlug },
    });
  } catch (err: unknown) {
    const sanitized = sanitizeMobileServerError(err, {
      fallbackMessage: "Sign-in is temporarily unavailable. Please try again.",
      context: "mobile/auth/login",
    });
    return NextResponse.json(
      { error: sanitized.message, code: sanitized.code },
      { status: sanitized.status },
    );
  }
}
