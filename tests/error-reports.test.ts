import { beforeEach, describe, expect, it, vi } from "vitest";
import { createProductSales } from "@/actions/sales";
import { POST as reportError } from "@/app/api/errors/route";
import { GET as syncDelta } from "@/app/api/mobile/v1/sync/delta/route";
import db from "@/db/knex";
import { recordError, removePersonalData } from "@/lib/error-reports";
import { claimRun } from "@/lib/last-runs";
import * as saleWriter from "@/lib/record-sale";
import { checkStuckUploads } from "@/lib/stuck-uploads";
import { upsertReportedSyncConflict } from "@/lib/sync-conflicts";
import { generateId } from "@/utils/generator";
import { openStore } from "./helpers/store";

const send = (body: object | string) =>
  reportError(
    new Request("http://localhost/api/errors", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

describe("error reports", () => {
  beforeEach(async () => {
    await db("error_reports").del();
    await db("auth_attempts").del();
  });

  it("takes out personal data", () => {
    const clean = removePersonalData(
      "No reply for ama@example.com on +233 24 400 0111 at https://shop.example.com/a?token=abc " +
        "for 'Ama Mensah', sale 0f8fad5b-d9cb-469f-a165-70867728950e",
    );
    expect(clean).not.toMatch(/ama|mensah|400|token=|469f/i);
    expect(clean).toContain("https://shop.example.com/a");
    expect(removePersonalData("Cannot read properties of undefined (reading 'name')")).toContain(
      "Cannot read properties of undefined",
    );
  });

  it("counts the same error instead of saving it again", async () => {
    for (const id of ["0f8fad5b-d9cb-469f-a165-70867728950e", "7c9e6679-7425-40de-944b-e07fc1f90ae7"]) {
      await recordError({ source: "server", place: "GET /api/x", error: new Error(`No row ${id}`) });
    }
    expect(await db("error_reports")).toMatchObject([
      { times: 2, message: "Error: No row [id]", place: "GET /api/x" },
    ]);
  });

  it("takes reports from phones, and ignores what is not a report", async () => {
    await send({ source: "phone", place: "sales/[id]", message: "Boom", appVersion: "1.1.0" });
    await send({ source: "server", place: "x", message: "Pretends to be the server" });
    await send("not json");
    await send({ source: "web", place: "x", message: "y", stack: "z".repeat(20_000) });
    expect(await db("error_reports")).toMatchObject([
      { source: "phone", place: "sales/[id]", app_version: "1.1.0" },
    ]);
  });

  it("lets one caller run a job in each period", async () => {
    const name = generateId();
    const claims = await Promise.all([claimRun(name, 60_000), claimRun(name, 60_000)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await db("last_runs").where({ name }).update({ ran_at_ms: Date.now() - 60_001 });
    expect(await claimRun(name, 60_000)).toBe(true);
  });
});

describe("alerts for the store's admins", () => {
  const alerts = (userId: string, about: string) =>
    db("notifications").where({ user_id: userId, reference_type: about });

  it("tells them once an hour that sales cannot be saved, but not when a sale is refused", async () => {
    const store = await openStore();
    store.signInOnWeb("cashier");
    const sell = (quantity: number) =>
      createProductSales(
        {
          customer: { name: "Walk-in Customer", phonenumber: "" },
          payment_mode: "cash",
          checkout_id: generateId(),
        } as any,
        [{ id: store.productId, name: "Milo", quantity, unit_price: 10 }] as any,
      );
    expect((await sell(500)).success).toBe(false);
    expect(await alerts(store.adminId, "failed_sale")).toHaveLength(0);

    const broken = vi
      .spyOn(saleWriter, "recordSale")
      .mockRejectedValue(new Error("SQLITE_IOERR: disk I/O error"));
    const answer = await sell(1);
    expect(answer).toMatchObject({ success: false });
    expect(JSON.stringify(answer)).not.toContain("SQLITE");
    expect((await store.sell("cashier")).status).toBeGreaterThanOrEqual(500);
    broken.mockRestore();
    expect(await alerts(store.adminId, "failed_sale")).toHaveLength(1);
    expect((await sell(1)).success).toBe(true);
  });

  it("tells them about uploads that are stuck on a phone", async () => {
    const store = await openStore();
    const user = { id: store.cashierId, username: "esi" };
    const check = (waiting: number, waitingMinutes: number) =>
      checkStuckUploads({ tenantId: store.tenantId, user, waiting, waitingMinutes });
    await check(3, 20);
    await check(0, 500);
    await check(NaN, NaN);
    expect(await alerts(store.adminId, "stuck_uploads")).toHaveLength(0);
    await check(3, 180);
    await check(4, 200);
    expect(await alerts(store.adminId, "stuck_uploads")).toMatchObject([
      { message: expect.stringContaining("has 3 changes that did not reach the store for 3 hours") },
    ]);
  });

  it("still answers phones that do not say what is waiting", async () => {
    const store = await openStore();
    const answer = await store.call("cashier", (req) => syncDelta(new Request(`${req.url}?cursor=0`, { headers: req.headers })), {});
    expect(answer.status).toBe(200);
  });

  it("tells them once about a phone sale that the store refused", async () => {
    const store = await openStore();
    const conflict = {
      tenantId: store.tenantId,
      reportedByUserId: store.cashierId,
      clientMutationId: generateId(),
      entityType: "sale",
      operation: "create",
      endpoint: "/api/mobile/v1/sales",
      method: "POST",
      payloadJson: "{}",
      conflictReason: "Not enough stock",
    };
    await upsertReportedSyncConflict(conflict);
    await upsertReportedSyncConflict(conflict);
    expect(await alerts(store.adminId, "sync_conflict")).toHaveLength(1);
  });
});
