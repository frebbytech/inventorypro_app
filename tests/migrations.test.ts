import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Client_Libsql from "@libsql/knex-libsql";
import knex, { type Knex } from "knex";
import { afterEach, describe, expect, it } from "vitest";
import { rollBackLastMigration, runMigrations } from "@/db/migrate";
import { migrations } from "@/db/migrations";

const FIRST_REVERSIBLE = migrations.findIndex(({ name }) => name.includes("pesewas"));
const REVERSIBLE = migrations.slice(FIRST_REVERSIBLE).map(({ name }) => name);

const opened: { db: Knex; file: string }[] = [];

function openDatabase(): Knex {
  const file = path.join(os.tmpdir(), `migrations-${crypto.randomUUID()}.db`);
  const db = knex({
    client: Client_Libsql as never,
    connection: { filename: `file:${file}` },
    useNullAsDefault: true,
    pool: { min: 0, max: 1 },
  });
  opened.push({ db, file });
  return db;
}

afterEach(async () => {
  for (const { db, file } of opened.splice(0)) {
    await db.destroy();
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
  }
});

/** Everything that defines the database, without the spaces a rebuild may change. */
async function schemaOf(db: Knex): Promise<string[]> {
  const rows = await db("sqlite_master")
    .whereNotNull("sql")
    .whereRaw("name NOT LIKE 'knex_%'")
    .orderBy(["type", "name"])
    .select("type", "name", "sql");
  return rows.map((row: { type: string; name: string; sql: string }) => `${row.type} ${row.name} ${row.sql.replace(/\s+/g, " ")}`);
}

/** A store as the previous version left it: decimal amounts, refunds inside `details`. */
async function openOldStore(): Promise<Knex> {
  const db = openDatabase();
  for (const migration of migrations.slice(0, FIRST_REVERSIBLE)) await migration.up(db);
  await db("users").insert({
    id: "u1",
    tenant_id: "default-tenant",
    username: "ama",
    email: "ama@example.com",
    firstname: "Ama",
    lastname: "Mensah",
    password_hash: "x",
    role: "admin",
  });
  await db("customers").insert({
    id: "c1",
    tenant_id: "default-tenant",
    user_id: "u1",
    name: "Walk-in",
  });
  // 0.1 + 0.2 and 19.99 are the amounts that decimals get wrong.
  const amounts = [0.1, 0.2, 19.99, 1234.56, 4.35, 1.15, 70.07];
  await db("sales").insert(
    amounts.map((amount, index) => ({
      id: `s${index}`,
      tenant_id: "default-tenant",
      customer_id: "c1",
      user_id: "u1",
      receipt_number: `R-${index}`,
      date: "2026-12-01T10:00:00.000Z",
      total_amount: amount,
      payment_mode: "cash",
      status: index === 4 ? "failed" : "completed",
      details:
        index === 4
          ? JSON.stringify({
              refunded: true,
              refundReason: "Broken lid",
              refundedAt: "2026-12-02T09:00:00.000Z",
              refundedBy: "ama",
            })
          : "{}",
    })),
  );
  return db;
}

const totals = (db: Knex, column: string) =>
  db("sales").sum({ total: column }).first().then((row) => Number(row?.total));

describe("database migrations", () => {
  it("builds a new, empty database from migrations alone", async () => {
    const db = openDatabase();
    expect(await runMigrations(db)).toEqual(migrations.map(({ name }) => name));
    expect(await runMigrations(db)).toEqual([]);
    for (const table of ["sales", "refunds", "settings", "audit_logs", "auth_attempts"]) {
      expect(await db.schema.hasTable(table)).toBe(true);
    }
    const check = await db.raw("PRAGMA foreign_key_check");
    expect(check.rows ?? check).toHaveLength(0);
  });

  it("upgrades an old store with the same sales total, and can go back", async () => {
    const db = await openOldStore();
    const oldTotal = await totals(db, "total_amount");
    const oldSchema = await schemaOf(db);
    const oldSales = await db("sales").orderBy("id");

    await runMigrations(db);
    expect(await totals(db, "total_amount_pesewas")).toBe(Math.round(oldTotal * 100));
    expect(await totals(db, "total_amount")).toBeCloseTo(oldTotal, 6);
    expect(await db("refunds")).toMatchObject([
      {
        sale_id: "s4",
        kind: "refunded",
        amount_pesewas: 435,
        reason: "Broken lid",
        user_id: "u1",
        created_at: "2026-12-02T09:00:00.000Z",
      },
    ]);
    expect((await db("sales").where("id", "s4").first()).reversal).toBe("refunded");
    const newSchema = await schemaOf(db);

    for (const name of [...REVERSIBLE].reverse()) {
      expect(await rollBackLastMigration(db)).toEqual([name]);
    }
    expect(await schemaOf(db)).toEqual(oldSchema);
    expect(await db("sales").orderBy("id")).toEqual(oldSales);
    await expect(rollBackLastMigration(db)).rejects.toThrow(/Restore a backup/);

    expect(await runMigrations(db)).toEqual(REVERSIBLE);
    expect(await schemaOf(db)).toEqual(newSchema);
  });

  it("changes nothing when an amount cannot be converted", async () => {
    const db = await openOldStore();
    await db("sales").where("id", "s0").update({ total_amount: 1e17 });
    const before = await schemaOf(db);
    await expect(runMigrations(db)).rejects.toThrow();
    expect(await schemaOf(db)).toEqual(before);
    expect(await db.schema.hasColumn("sales", "total_amount_pesewas")).toBe(false);
  });

  it("keeps the decimal and the pesewa column equal, whichever is written", async () => {
    const db = await openOldStore();
    await runMigrations(db);
    const amounts = () =>
      db("sales").where("id", "s0").first("total_amount", "total_amount_pesewas");

    await db("sales").where("id", "s0").update({ total_amount: 12.34 });
    expect(await amounts()).toEqual({ total_amount: 12.34, total_amount_pesewas: 1234 });
    await db("sales").where("id", "s0").update({ total_amount_pesewas: 505 });
    expect(await amounts()).toEqual({ total_amount: 5.05, total_amount_pesewas: 505 });
  });
});
