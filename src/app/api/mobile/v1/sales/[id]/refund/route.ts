import { NextResponse } from "next/server";
import db from "@/db/knex";
import { publishSyncEvent, runWithIdempotency } from "@/lib/sync-bus";
import {
  extractClientMutationId,
  getSaleReceiptDetailDto,
  withMobileAuth,
} from "@/lib/mobile-api";
import { reverseSale } from "@/lib/reverse-sale";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return withMobileAuth(req, async ({ session, tenantId, clientMutationId }) => {
    const body = await req.json().catch(() => ({}));
    const mutationId = extractClientMutationId(req, body) || clientMutationId;

    const result = await runWithIdempotency({
      tenantId,
      clientMutationId: mutationId,
      endpoint: `POST:/api/mobile/v1/sales/${id}/refund`,
      handler: async (claim) => {
        const events = await db.transaction(async (trx) => {
          await claim(trx);
          return reverseSale(trx, {
            tenantId,
            saleId: id,
            kind: "refunded",
            // Phone apps from before reasons were required can leave it out.
            reason: String(body.reason ?? "").trim() || "No reason given",
            restock: body.restockItems !== false,
            actor: session,
          });
        });
        for (const event of events) publishSyncEvent(event);

        return {
          statusCode: 200,
          body: await getSaleReceiptDetailDto(tenantId, id, session),
        };
      },
    });

    return NextResponse.json(result.body, { status: result.statusCode });
  });
}
