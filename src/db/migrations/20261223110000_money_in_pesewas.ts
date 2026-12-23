import type { Knex } from "knex";

/** The tables the app uses. `orders` is left out because nothing reads or writes it. */
const MONEY_COLUMNS: Record<string, string[]> = {
  products: ["cost_price", "unit_price"],
  sales: ["total_amount"],
  sale_items: ["unit_price"],
  supplier_transactions: ["total_amount", "amount_paid", "balance"],
  supplier_transaction_items: ["unit_price", "total_price"],
  daily_sales_reports: ["total_sales_amount", "total_cost", "gross_profit"],
};

const inPesewas = (column: string) => `CAST(ROUND(${column} * 100) AS INTEGER)`;

/** Refuse to go on if the new column does not add up to the old one. */
async function assertSameTotal(
  knex: Knex,
  table: string,
  column: string,
): Promise<void> {
  const row = await knex(table)
    .select(
      knex.raw(`COALESCE(SUM(${column}), 0) AS old_total`),
      knex.raw(`COALESCE(SUM(${column}_pesewas), 0) AS new_total`),
      // An old amount such as 10.005 has no whole number of pesewas.
      knex.raw(
        `COALESCE(SUM(ABS(${column} * 100 - ${column}_pesewas) > 0.001), 0) AS rounded_rows`,
      ),
      knex.raw(
        `COALESCE(SUM(${column} IS NOT NULL AND ${column}_pesewas IS NULL), 0) AS missing_rows`,
      ),
    )
    .first();
  const roundedRows = Number(row.rounded_rows);
  const difference = Math.abs(Number(row.old_total) * 100 - Number(row.new_total));
  if (Number(row.missing_rows) > 0 || difference > 0.5 + roundedRows * 0.5) {
    throw new Error(
      `${table}.${column} adds up to ${row.old_total} before and ${Number(row.new_total) / 100} after. Nothing was changed.`,
    );
  }
  if (roundedRows > 0) {
    console.log(
      `[migrate] ${table}.${column}: rounded ${roundedRows} amounts to whole pesewas.`,
    );
  }
}

/**
 * Whole pesewas are the amount that counts. The old decimal columns stay equal to
 * them, whichever of the two is written, so the previous version of the app keeps
 * working during a release and after a rollback.
 */
async function keepColumnsEqual(
  knex: Knex,
  table: string,
  columns: string[],
): Promise<void> {
  const assign = (amount: (column: string) => string) =>
    columns
      .map(
        (column) =>
          `${column}_pesewas = ${amount(column)}, ${column} = ${amount(column)} / 100.0`,
      )
      .join(", ");
  const written = columns.flatMap((column) => [column, `${column}_pesewas`]);

  await knex.raw(`
    CREATE TRIGGER ${table}_money_insert AFTER INSERT ON ${table}
    BEGIN
      UPDATE ${table}
      SET ${assign((column) => `COALESCE(NEW.${column}_pesewas, ${inPesewas(`NEW.${column}`)})`)}
      WHERE rowid = NEW.rowid;
    END`);
  await knex.raw(`
    CREATE TRIGGER ${table}_money_update AFTER UPDATE OF ${written.join(", ")} ON ${table}
    WHEN ${columns
      .map((column) => `NEW.${column} IS NOT NEW.${column}_pesewas / 100.0`)
      .join(" OR ")}
    BEGIN
      UPDATE ${table}
      SET ${assign(
        (column) =>
          `CASE WHEN NEW.${column}_pesewas IS NOT OLD.${column}_pesewas THEN NEW.${column}_pesewas ELSE ${inPesewas(`NEW.${column}`)} END`,
      )}
      WHERE rowid = NEW.rowid;
    END`);
}

export async function up(knex: Knex): Promise<void> {
  for (const [table, columns] of Object.entries(MONEY_COLUMNS)) {
    for (const column of columns) {
      await knex.raw(`ALTER TABLE ${table} ADD COLUMN ${column}_pesewas INTEGER`);
    }
    await knex.raw(
      `UPDATE ${table} SET ${columns
        .map((column) => `${column}_pesewas = ${inPesewas(column)}`)
        .join(", ")}`,
    );
    for (const column of columns) {
      await assertSameTotal(knex, table, column);
    }
    await keepColumnsEqual(knex, table, columns);
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const [table, columns] of Object.entries(MONEY_COLUMNS)) {
    await knex.raw(`DROP TRIGGER ${table}_money_insert`);
    await knex.raw(`DROP TRIGGER ${table}_money_update`);
    for (const column of columns) {
      await knex.raw(`ALTER TABLE ${table} DROP COLUMN ${column}_pesewas`);
    }
  }
}
