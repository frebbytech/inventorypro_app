import { NextResponse } from "next/server";
import { revokeUserSessions } from "@/lib/auth";
import { withMobileAuth } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return withMobileAuth(req, async ({ session, token }) => {
    const revokedCount = await revokeUserSessions(session.id, {
      exceptToken: token,
    });

    return NextResponse.json({ revokedCount });
  });
}
