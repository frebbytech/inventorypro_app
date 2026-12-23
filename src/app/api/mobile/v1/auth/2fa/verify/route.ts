import { NextResponse } from "next/server";
import { createUserSession } from "@/lib/auth";
import { checkTwoFactorCode, recordSuccessfulSignIn } from "@/lib/sign-in";
import {
  getTenantStoreProfile,
  mapSessionUserToMobile,
  sanitizeMobileServerError,
} from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const signIn = await checkTwoFactorCode({
      challengeToken: String(body.challengeToken ?? ""),
      code: String(body.code ?? ""),
      channel: "mobile",
    });
    if (!signIn.ok) {
      return NextResponse.json({ error: signIn.message }, { status: signIn.status });
    }
    const { user, tenantId, tenantSlug, tenantName } = signIn;
    const role = user.role === "admin" ? "admin" : "member";
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000,
    ).toISOString();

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
      fallbackMessage:
        "Two-factor verification could not be completed. Please try again.",
      context: "mobile/auth/2fa/verify",
    });
    return NextResponse.json(
      { error: sanitized.message, code: sanitized.code },
      { status: sanitized.status },
    );
  }
}
