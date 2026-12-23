import { NextResponse } from "next/server";
import {
  createTwoFactorChallengeToken,
  issueAndSendTwoFactorCode,
} from "@/lib/security";
import {
  sanitizeMobileServerError,
  sanitizeServerMessage,
} from "@/lib/mobile-api";
import { findUserForNewCode } from "@/lib/sign-in";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const found = await findUserForNewCode(
      String(body.challengeToken ?? ""),
      "mobile",
    );
    if (!found.ok) {
      return NextResponse.json({ error: found.message }, { status: found.status });
    }
    const { user, tenantId } = found;
    const dispatch = await issueAndSendTwoFactorCode({
      ...user,
      tenant_id: tenantId,
    });
    if (!dispatch.success || !dispatch.codeId) {
      return NextResponse.json(
        {
          error: sanitizeServerMessage(
            dispatch.error,
            "Unable to resend verification code. Please try again.",
          ),
          code: "VALIDATION_ERROR",
        },
        { status: 400 },
      );
    }

    const nextChallengeToken = await createTwoFactorChallengeToken({
      userId: user.id,
      tenantId,
      codeId: dispatch.codeId,
      method: dispatch.method,
    });

    return NextResponse.json({
      challengeToken: nextChallengeToken,
      method: dispatch.method,
      maskedTarget: dispatch.maskedTarget || "",
    });
  } catch (err: unknown) {
    const sanitized = sanitizeMobileServerError(err, {
      fallbackMessage: "Unable to resend verification code. Please try again.",
      context: "mobile/auth/2fa/resend",
    });
    return NextResponse.json(
      { error: sanitized.message, code: sanitized.code },
      { status: sanitized.status },
    );
  }
}
