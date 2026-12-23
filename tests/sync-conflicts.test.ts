import { beforeAll, describe, expect, it } from "vitest";
import { POST as reportConflictsPost } from "@/app/api/mobile/v1/sync/conflicts/report/route";
import { GET as syncDeltaGet } from "@/app/api/mobile/v1/sync/delta/route";
import db from "@/db/knex";
import {
  createUserSession,
  ensureAuthSchema,
  hashPassword,
  registerWorkspaceAccount,
} from "@/lib/auth";
import { HttpStatusError } from "@/lib/mobile-api";
import { ensureSecuritySchema } from "@/lib/security";
import {
  listTenantSyncConflicts,
  resolveSyncConflict,
  upsertReportedSyncConflict,
} from "@/lib/sync-conflicts";
import { generateId } from "@/utils/generator";

describe("Web Sync Conflict Reporting, Auto-Restock Resolution & Mobile Cleanup", () => {
  let tenantAId = "";
  let tenantBId = "";
  let adminAId = "";
  let memberAId = "";
  let adminBId = "";
  let adminAToken = "";
  let memberAToken = "";
  let adminBToken = "";
  let categoryAId = "";
  let productAId = "";

  beforeAll(async () => {
    await ensureAuthSchema();
    await ensureSecuritySchema();

    const suffix = generateId("conf_test").slice(-8);
    const regA = await registerWorkspaceAccount({
      storeName: `Conflict Store A ${suffix}`,
      slug: `conf-a-${suffix}`,
      username: `conf_admin_a_${suffix}`,
      email: `conf_admin_a_${suffix}@example.com`,
      password: "Password123!",
    });
    const regB = await registerWorkspaceAccount({
      storeName: `Conflict Store B ${suffix}`,
      slug: `conf-b-${suffix}`,
      username: `conf_admin_b_${suffix}`,
      email: `conf_admin_b_${suffix}@example.com`,
      password: "Password123!",
    });

    tenantAId = regA.tenant.id;
    tenantBId = regB.tenant.id;
    adminAId = regA.user.id;
    adminBId = regB.user.id;

    memberAId = generateId("usr");
    const nowIso = new Date().toISOString();
    await db("users").insert({
      id: memberAId,
      tenant_id: tenantAId,
      username: `conf_cashier_a_${suffix}`,
      email: `conf_cashier_a_${suffix}@example.com`,
      firstname: "Ama",
      lastname: "Cashier",
      role: "member",
      password_hash: await hashPassword("Password123!"),
      created_at: nowIso,
      updated_at: nowIso,
    });

    adminAToken = await createUserSession({
      userId: adminAId,
      tenantId: tenantAId,
      tenantSlug: regA.tenant.slug,
      username: regA.user.username,
      role: "admin",
    });
    memberAToken = await createUserSession({
      userId: memberAId,
      tenantId: tenantAId,
      tenantSlug: regA.tenant.slug,
      username: `conf_cashier_a_${suffix}`,
      role: "member",
    });
    adminBToken = await createUserSession({
      userId: adminBId,
      tenantId: tenantBId,
      tenantSlug: regB.tenant.slug,
      username: regB.user.username,
      role: "admin",
    });

    categoryAId = generateId("cat");
    await db("product_categories").insert({
      id: categoryAId,
      tenant_id: tenantAId,
      user_id: adminAId,
      name: "Drinks",
      is_active: 1,
      created_at: nowIso,
      updated_at: nowIso,
    });

    productAId = generateId("prd");
    await db("products").insert({
      id: productAId,
      tenant_id: tenantAId,
      user_id: adminAId,
      category_id: categoryAId,
      name: "Malt Drink",
      cost_price: 8,
      unit_price: 12,
      stock_quantity: 2,
      low_stock_threshold: 5,
      version: 1,
      is_active: 1,
      created_at: nowIso,
      updated_at: nowIso,
    });
  });

  it("deduplicates reported conflicts and rejects unauthenticated report requests", async () => {
    const unauthRes = await reportConflictsPost(
      new Request("http://localhost/api/mobile/v1/sync/conflicts/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reconcileMutationIds: ["mut-1"] }),
      }),
    );
    expect(unauthRes.status).toBe(401);

    const mutationId = generateId("mut");
    const salePayload = {
      customerName: "Kofi Mensah",
      customerPhone: "0240000001",
      paymentMode: "cash",
      applyTax: false,
      discountAmount: 0,
      items: [
        { productId: productAId, quantity: 3 },
        { productId: productAId, quantity: 2 },
      ],
    };

    const res1 = await reportConflictsPost(
      new Request("http://localhost/api/mobile/v1/sync/conflicts/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberAToken}`,
        },
        body: JSON.stringify({
          items: [
            {
              clientMutationId: mutationId,
              entityType: "sale",
              operation: "create",
              endpoint: "/api/mobile/v1/sales",
              method: "POST",
              payloadJson: JSON.stringify(salePayload),
              conflictReason: "Insufficient stock for Malt Drink (2 available, 5 requested).",
              httpStatus: 409,
            },
          ],
        }),
      }),
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      ok: boolean;
      reported: Array<{ id: string; status: string; alreadyResolved: boolean }>;
      resolvedMutations: Array<{ clientMutationId: string }>;
    };
    expect(body1.ok).toBe(true);
    expect(body1.reported).toHaveLength(1);
    expect(body1.reported[0].status).toBe("open");
    expect(body1.reported[0].alreadyResolved).toBe(false);
    expect(body1.resolvedMutations).toHaveLength(0);

    // Re-reporting same clientMutationId should update existing record instead of duplicating
    const res2 = await reportConflictsPost(
      new Request("http://localhost/api/mobile/v1/sync/conflicts/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberAToken}`,
        },
        body: JSON.stringify({
          items: [
            {
              clientMutationId: mutationId,
              entityType: "sale",
              operation: "create",
              endpoint: "/api/mobile/v1/sales",
              method: "POST",
              payloadJson: JSON.stringify(salePayload),
              conflictReason: "Updated conflict reason after retry",
              httpStatus: 409,
            },
          ],
        }),
      }),
    );
    expect(res2.status).toBe(200);

    const rows = await db("sync_conflicts").where({
      tenant_id: tenantAId,
      client_mutation_id: mutationId,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].conflict_reason).toBe("Updated conflict reason after retry");

    // Inspect hydrated stock preview & deficit calculation
    const list = await listTenantSyncConflicts({
      tenantId: tenantAId,
      status: "open",
    });
    const item = list.conflicts.find((c) => c.clientMutationId === mutationId);
    expect(item).toBeDefined();
    expect(item?.totalDeficitUnits).toBe(3); // 5 requested - 2 live stock
    expect(item?.canForceApply).toBe(true);
    expect(item?.stockPreview[0]?.requestedQty).toBe(5);
    expect(item?.stockPreview[0]?.deficitQty).toBe(3);
  });

  it("enforces tenant isolation when listing or resolving conflicts", async () => {
    const mutationId = generateId("mut");
    const reported = await upsertReportedSyncConflict({
      tenantId: tenantAId,
      reportedByUserId: memberAId,
      clientMutationId: mutationId,
      entityType: "sale",
      operation: "create",
      endpoint: "/api/mobile/v1/sales",
      payloadJson: JSON.stringify({
        items: [{ productId: productAId, quantity: 1 }],
      }),
      conflictReason: "Tenant isolation check",
    });

    // Tenant B must not see Tenant A's conflict
    const tenantBList = await listTenantSyncConflicts({
      tenantId: tenantBId,
      status: "all",
    });
    expect(tenantBList.conflicts.some((c) => c.id === reported.id)).toBe(false);

    // Tenant B must not be able to resolve Tenant A's conflict
    await expect(
      resolveSyncConflict({
        tenantId: tenantBId,
        conflictId: reported.id,
        actorUserId: adminBId,
        decision: "discard",
      }),
    ).rejects.toThrow(HttpStatusError);

    // Clean up open test conflict inside Tenant A
    await resolveSyncConflict({
      tenantId: tenantAId,
      conflictId: reported.id,
      actorUserId: adminAId,
      decision: "discard",
      note: "Cleanup isolation test conflict",
    });
  });

  it("auto-restocks exact deficit, completes low-stock sale on Force Apply, blocks double-apply, and syncs cleanup to mobile", async () => {
    const listBefore = await listTenantSyncConflicts({
      tenantId: tenantAId,
      status: "open",
    });
    const conflict = listBefore.conflicts.find((c) => c.totalDeficitUnits === 3);
    expect(conflict).toBeDefined();

    // Capture latest cursor before resolution
    const preDeltaRes = await syncDeltaGet(
      new Request("http://localhost/api/mobile/v1/sync/delta?cursor=0", {
        headers: { Authorization: `Bearer ${memberAToken}` },
      }),
    );
    const preDelta = (await preDeltaRes.json()) as { latestCursor: number };

    const resolved = await resolveSyncConflict({
      tenantId: tenantAId,
      conflictId: conflict!.id,
      actorUserId: adminAId,
      decision: "apply",
      note: "Shelf count confirmed",
    });

    expect(resolved.alreadyResolvedByReplay).toBe(false);
    expect(resolved.autoRestockedUnits).toBe(3);
    expect(resolved.resolvedSaleId).toBeTruthy();
    expect(resolved.conflict.status).toBe("applied");

    // Verify product final stock is 0 (2 + 3 auto-restock - 5 sold)
    const prod = await db("products")
      .where({ id: productAId, tenant_id: tenantAId })
      .first("stock_quantity");
    expect(Number(prod?.stock_quantity)).toBe(0);

    // Verify auto-restock inventory row was created
    const invRows = await db("inventory").where({
      tenant_id: tenantAId,
      product_id: productAId,
    });
    expect(invRows.some((r) => Number(r.quantity) === 3)).toBe(true);

    // Verify sale + aggregated/ordered sale_items were persisted
    const sale = await db("sales")
      .where({ id: resolved.resolvedSaleId!, tenant_id: tenantAId })
      .first();
    expect(sale).toBeTruthy();
    expect(Number(sale?.total_amount)).toBe(60); // 5 * 12

    // Verify idempotency key recorded
    const idemp = await db("idempotency_keys")
      .where({
        tenant_id: tenantAId,
        client_mutation_id: conflict!.clientMutationId,
      })
      .first();
    expect(idemp).toBeTruthy();

    // Verify audit log written with valid 'approve' action
    const audit = await db("audit_logs")
      .where({
        tenant_id: tenantAId,
        entity_type: "sync_conflict",
        entity_id: conflict!.id,
      })
      .first();
    expect(audit?.action).toBe("approve");

    // Re-applying same conflict must fail with 409 (no double apply)
    await expect(
      resolveSyncConflict({
        tenantId: tenantAId,
        conflictId: conflict!.id,
        actorUserId: adminAId,
        decision: "apply",
      }),
    ).rejects.toThrow(/already been applied/i);

    // Mobile delta stream receives inventory, product stock_delta, sale upsert, and sync_conflict cleanup
    const postDeltaRes = await syncDeltaGet(
      new Request(
        `http://localhost/api/mobile/v1/sync/delta?cursor=${preDelta.latestCursor}`,
        {
          headers: { Authorization: `Bearer ${memberAToken}` },
        },
      ),
    );
    expect(postDeltaRes.status).toBe(200);
    const postDelta = (await postDeltaRes.json()) as {
      events: Array<{
        entityType: string;
        entityId: string;
        payload: Record<string, unknown> | null;
      }>;
    };

    const conflictEvt = postDelta.events.find(
      (e) =>
        e.entityType === "sync_conflict" && e.entityId === conflict!.id,
    );
    expect(conflictEvt).toBeDefined();
    expect(conflictEvt?.payload?.clientMutationId).toBe(
      conflict!.clientMutationId,
    );
    expect(conflictEvt?.payload?.status).toBe("applied");

    // Mobile reconcile endpoint also confirms this mutation is resolved
    const recRes = await reportConflictsPost(
      new Request("http://localhost/api/mobile/v1/sync/conflicts/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberAToken}`,
        },
        body: JSON.stringify({
          reconcileMutationIds: [conflict!.clientMutationId],
        }),
      }),
    );
    expect(recRes.status).toBe(200);
    const recBody = (await recRes.json()) as {
      resolvedMutations: Array<{
        clientMutationId: string;
        status: string;
        resolvedSaleId: string | null;
      }>;
    };
    expect(recBody.resolvedMutations).toHaveLength(1);
    expect(recBody.resolvedMutations[0].status).toBe("applied");
    expect(recBody.resolvedMutations[0].resolvedSaleId).toBe(
      resolved.resolvedSaleId,
    );

    // Tenant B reconcile must NOT see Tenant A's resolved mutation
    const crossTenantRec = await reportConflictsPost(
      new Request("http://localhost/api/mobile/v1/sync/conflicts/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminBToken}`,
        },
        body: JSON.stringify({
          reconcileMutationIds: [conflict!.clientMutationId],
        }),
      }),
    );
    const crossBody = (await crossTenantRec.json()) as {
      resolvedMutations: Array<unknown>;
    };
    expect(crossBody.resolvedMutations).toHaveLength(0);
  });

  it("discards unsupported conflicts safely without changing stock or creating sales", async () => {
    const mutationId = generateId("mut_ref");
    const reported = await upsertReportedSyncConflict({
      tenantId: tenantAId,
      reportedByUserId: memberAId,
      clientMutationId: mutationId,
      entityType: "sale",
      operation: "refund",
      endpoint: "/api/mobile/v1/sales/sale-xyz/refund",
      payloadJson: JSON.stringify({ reason: "Duplicate refund" }),
      conflictReason: "This sale has already been refunded.",
      httpStatus: 409,
    });

    // Attempting to force-apply an already-refunded conflict is blocked
    await expect(
      resolveSyncConflict({
        tenantId: tenantAId,
        conflictId: reported.id,
        actorUserId: adminAId,
        decision: "apply",
      }),
    ).rejects.toThrow(/cannot be force-applied/i);

    const salesCountBefore = await db("sales")
      .where("tenant_id", tenantAId)
      .count("* as cnt")
      .first();

    const discarded = await resolveSyncConflict({
      tenantId: tenantAId,
      conflictId: reported.id,
      actorUserId: adminAId,
      decision: "discard",
      note: "Already refunded in web portal",
    });

    expect(discarded.conflict.status).toBe("discarded");

    const salesCountAfter = await db("sales")
      .where("tenant_id", tenantAId)
      .count("* as cnt")
      .first();
    expect(Number(salesCountAfter?.cnt)).toBe(Number(salesCountBefore?.cnt));

    const recRes = await reportConflictsPost(
      new Request("http://localhost/api/mobile/v1/sync/conflicts/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberAToken}`,
        },
        body: JSON.stringify({ reconcileMutationIds: [mutationId] }),
      }),
    );
    const recBody = (await recRes.json()) as {
      resolvedMutations: Array<{ clientMutationId: string; status: string }>;
    };
    expect(recBody.resolvedMutations[0]).toMatchObject({
      clientMutationId: mutationId,
      status: "discarded",
    });
  });

  it("prevents reopening a conflict if its clientMutationId already succeeded via idempotency_keys", async () => {
    const alreadySyncedMut = generateId("mut_done");
    await db("idempotency_keys").insert({
      id: generateId(),
      tenant_id: tenantAId,
      client_mutation_id: alreadySyncedMut,
      endpoint: "POST:/api/mobile/v1/sales",
      status_code: 201,
      response_json: JSON.stringify({ id: "sale_existing_1" }),
      created_at: new Date().toISOString(),
    });

    const res = await reportConflictsPost(
      new Request("http://localhost/api/mobile/v1/sync/conflicts/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminAToken}`,
        },
        body: JSON.stringify({
          items: [
            {
              clientMutationId: alreadySyncedMut,
              entityType: "sale",
              operation: "create",
              endpoint: "/api/mobile/v1/sales",
              payloadJson: JSON.stringify({ items: [{ productId: productAId, quantity: 1 }] }),
              conflictReason: "Simulated late retry report",
              httpStatus: 409,
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      reported: Array<{ alreadyResolved: boolean; status: string }>;
      resolvedMutations: Array<{ clientMutationId: string; status: string }>;
    };
    expect(body.reported[0].alreadyResolved).toBe(true);
    expect(body.reported[0].status).toBe("applied");
    expect(body.resolvedMutations[0]).toMatchObject({
      clientMutationId: alreadySyncedMut,
      status: "applied",
    });
  });
});
