import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpStatusError, withMobileAuth } from "@/lib/mobile-api";
import {
  markConflictResolvedFromMobile,
  reconcileConflictMutationsForMobile,
  upsertReportedSyncConflict,
} from "@/lib/sync-conflicts";

export const dynamic = "force-dynamic";

const reportedItemSchema = z.object({
  clientMutationId: z.string().trim().min(1).max(160),
  entityType: z.string().trim().min(1).max(80),
  operation: z.string().trim().min(1).max(80),
  endpoint: z.string().trim().min(1).max(300),
  method: z.string().trim().min(1).max(16).optional(),
  payloadJson: z.string().max(100_000).optional(),
  conflictReason: z.string().trim().min(1).max(1000),
  httpStatus: z.number().int().min(400).max(599).optional(),
});

const resolvedFromMobileSchema = z.object({
  clientMutationId: z.string().trim().min(1).max(160),
  resolution: z.enum(["applied", "discarded"]),
});

const requestBodySchema = z.object({
  items: z.array(reportedItemSchema).max(50).optional(),
  reconcileMutationIds: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
  resolvedFromMobile: z.array(resolvedFromMobileSchema).max(100).optional(),
});

export async function POST(req: Request) {
  return withMobileAuth(req, async ({ session, tenantId }) => {
    let rawBody: unknown = null;
    try {
      rawBody = await req.json();
    } catch {
      throw new HttpStatusError("Invalid JSON request body.", 400);
    }

    const parsed = requestBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HttpStatusError("Invalid conflict sync payload.", 400);
    }

    const data = parsed.data;
    const reported: Array<{
      id: string;
      clientMutationId: string;
      status: string;
      alreadyResolved: boolean;
    }> = [];

    if (Array.isArray(data.items) && data.items.length > 0) {
      for (const item of data.items) {
        const res = await upsertReportedSyncConflict({
          tenantId,
          reportedByUserId: session.id,
          clientMutationId: item.clientMutationId,
          entityType: item.entityType,
          operation: item.operation,
          endpoint: item.endpoint,
          method: item.method,
          payloadJson: item.payloadJson ?? "{}",
          conflictReason: item.conflictReason,
          httpStatus: item.httpStatus,
        });
        reported.push(res);
      }
    }

    let updatedFromMobile = 0;
    if (Array.isArray(data.resolvedFromMobile) && data.resolvedFromMobile.length > 0) {
      const appliedIds = data.resolvedFromMobile
        .filter((r) => r.resolution === "applied")
        .map((r) => r.clientMutationId);
      const discardedIds = data.resolvedFromMobile
        .filter((r) => r.resolution === "discarded")
        .map((r) => r.clientMutationId);

      if (appliedIds.length > 0) {
        updatedFromMobile += await markConflictResolvedFromMobile({
          tenantId,
          userId: session.id,
          clientMutationIds: appliedIds,
          resolution: "applied",
        });
      }
      if (discardedIds.length > 0) {
        updatedFromMobile += await markConflictResolvedFromMobile({
          tenantId,
          userId: session.id,
          clientMutationIds: discardedIds,
          resolution: "discarded",
        });
      }
    }

    const mutationIdsToCheck = Array.from(
      new Set([
        ...(data.reconcileMutationIds ?? []),
        ...reported.map((r) => r.clientMutationId),
      ]),
    );

    const resolvedMutations =
      mutationIdsToCheck.length > 0
        ? await reconcileConflictMutationsForMobile({
            tenantId,
            mutationIds: mutationIdsToCheck,
          })
        : [];

    return NextResponse.json({
      ok: true,
      reported,
      resolvedMutations,
      updatedFromMobile,
    });
  });
}
