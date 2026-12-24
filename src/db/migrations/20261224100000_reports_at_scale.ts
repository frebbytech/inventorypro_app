import type { Knex } from "knex";
import { createTenantScopedViews } from "./legacy/tenant-schema";
import * as reportingViews from "./20261223130000_reporting_views";

/** One format, UTC with milliseconds, so that text order is time order and indexes work. */
const inIsoFormat = (column: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`;
const ISO_PATTERN = "'????-??-??T??:??:??.???Z'";

const INDEXES: Record<string, string> = {
  sales_idx_tenant_date: "sales (tenant_id, date)",
  // Has every column that totals need, so they never read the sales themselves.
  sales_idx_tenant_status_date:
    "sales (tenant_id, status, date, user_id, payment_mode, total_amount_pesewas)",
  sales_idx_customer_date: "sales (customer_id, date)",
  sales_idx_user_date: "sales (user_id, date)",
  audit_logs_idx_tenant_created: "audit_logs (tenant_id, created_at)",
  audit_logs_idx_entity_created: "audit_logs (tenant_id, entity_id, created_at)",
  activity_logs_idx_tenant_created: "activity_logs (tenant_id, created_at)",
  notifications_idx_user_created: "notifications (user_id, created_at)",
  notifications_idx_user_unread: "notifications (user_id, is_read)",
  customers_idx_tenant_created: "customers (tenant_id, created_at)",
  products_idx_tenant_created: "products (tenant_id, created_at)",
  inventory_idx_tenant_restocked: "inventory (tenant_id, restock_date)",
};

/** Count a sale in its month, or take it out again. `row` is OLD or NEW. */
const addSale = (row: "OLD" | "NEW", sign: "+" | "-") => `
  INSERT INTO sales_month_totals (tenant_id, user_id, month, sales, revenue_pesewas)
  SELECT ${row}.tenant_id, ${row}.user_id, substr(COALESCE(${row}.date, ${row}.created_at), 1, 7),
         ${sign}1, ${sign}COALESCE(${row}.total_amount_pesewas, 0)
  WHERE ${row}.status = 'completed'
  ON CONFLICT (tenant_id, user_id, month) DO UPDATE SET
    sales = sales + excluded.sales,
    revenue_pesewas = revenue_pesewas + excluded.revenue_pesewas;`;

const addItems = (from: string, sign: "+" | "-", where = "") => `
  INSERT INTO product_sales_totals (tenant_id, user_id, product_id, quantity, revenue_pesewas)
  SELECT s.tenant_id, s.user_id, i.product_id, ${sign}i.quantity,
         ${sign}i.quantity * COALESCE(i.unit_price_pesewas, 0)
  FROM ${from}
  WHERE ${where || "s.status = 'completed'"}
  ON CONFLICT (tenant_id, user_id, product_id) DO UPDATE SET
    quantity = quantity + excluded.quantity,
    revenue_pesewas = revenue_pesewas + excluded.revenue_pesewas;`;

const itemRow = (row: "OLD" | "NEW") =>
  `(SELECT ${row}.product_id AS product_id, ${row}.quantity AS quantity,
           ${row}.unit_price_pesewas AS unit_price_pesewas) i
   JOIN sales s ON s.id = ${row}.sales_id`;

/** Sales keep their totals up to date themselves, whichever part of the app writes them. */
const TRIGGERS: Record<string, string> = {
  sales_date_insert: `AFTER INSERT ON sales
    WHEN NEW.date IS NULL OR NEW.date NOT GLOB ${ISO_PATTERN}
    BEGIN
      UPDATE sales
      SET date = COALESCE(${inIsoFormat("NEW.date")}, ${inIsoFormat("NEW.created_at")}, ${inIsoFormat("'now'")})
      WHERE rowid = NEW.rowid;
    END`,
  sales_date_update: `AFTER UPDATE OF date ON sales
    WHEN NEW.date NOT GLOB ${ISO_PATTERN} AND ${inIsoFormat("NEW.date")} IS NOT NULL
    BEGIN
      UPDATE sales SET date = ${inIsoFormat("NEW.date")} WHERE rowid = NEW.rowid;
    END`,
  sales_totals_insert: `AFTER INSERT ON sales BEGIN ${addSale("NEW", "+")} END`,
  sales_totals_update: `AFTER UPDATE OF status, date, total_amount_pesewas ON sales
    BEGIN ${addSale("OLD", "-")} ${addSale("NEW", "+")} END`,
  sales_totals_delete: `BEFORE DELETE ON sales
    BEGIN ${addSale("OLD", "-")} ${addItems("sale_items i JOIN sales s ON s.id = i.sales_id", "-", "i.sales_id = OLD.id AND s.status = 'completed'")} END`,
  // A refund or a cancelled sale changes the status and keeps the items.
  sales_items_status: `AFTER UPDATE OF status ON sales
    WHEN (OLD.status = 'completed') <> (NEW.status = 'completed')
    BEGIN
      ${addItems("sale_items i JOIN sales s ON s.id = i.sales_id", "+", "i.sales_id = NEW.id AND NEW.status = 'completed'")}
      ${addItems("sale_items i JOIN sales s ON s.id = i.sales_id", "-", "i.sales_id = OLD.id AND OLD.status = 'completed'")}
    END`,
  sale_items_cost_insert: `AFTER INSERT ON sale_items WHEN NEW.cost_price_pesewas IS NULL
    BEGIN
      UPDATE sale_items
      SET cost_price_pesewas = (SELECT cost_price_pesewas FROM products WHERE id = NEW.product_id)
      WHERE rowid = NEW.rowid;
    END`,
  sale_items_totals_insert: `AFTER INSERT ON sale_items BEGIN ${addItems(itemRow("NEW"), "+")} END`,
  sale_items_totals_update: `AFTER UPDATE OF product_id, quantity, unit_price_pesewas ON sale_items
    BEGIN ${addItems(itemRow("OLD"), "-")} ${addItems(itemRow("NEW"), "+")} END`,
  sale_items_totals_delete: `AFTER DELETE ON sale_items BEGIN ${addItems(itemRow("OLD"), "-")} END`,
};

const VIEWS: Record<string, string> = {
  // Counts the items of the sales that are shown, instead of those of every shop first.
  // `stored_status` is the column itself, which an index can find.
  v_sale_summary: `
    SELECT
      s.id AS sale_id,
      s.tenant_id AS tenant_id,
      s.customer_id AS customer_id,
      s.user_id AS user_id,
      s.receipt_number AS receipt_number,
      c.name AS customer_name,
      c.phonenumber AS phonenumber,
      u.username AS user_name,
      s.date AS sale_date,
      s.total_amount AS total_amount,
      s.total_amount_pesewas AS total_amount_pesewas,
      s.payment_mode AS payment_mode,
      COALESCE(s.reversal, s.status) AS status,
      s.status AS stored_status,
      s.details AS details,
      (SELECT COUNT(0) FROM sale_items si WHERE si.sales_id = s.id) AS item_count,
      s.created_at AS created_at,
      s.updated_at AS updated_at
    FROM sales s
    JOIN customers c ON s.customer_id = c.id
    JOIN users u ON s.user_id = u.id`,
  // Profit comes from the cost when the item was sold, not from today's cost.
  v_sale_items_detail: `
    SELECT
      si.id AS sale_item_id,
      s.tenant_id AS tenant_id,
      s.id AS sale_id,
      si.product_id AS product_id,
      p.name AS product_name,
      COALESCE(si.cost_price_pesewas, p.cost_price_pesewas) / 100.0 AS cost_price,
      COALESCE(si.cost_price_pesewas, p.cost_price_pesewas) AS cost_price_pesewas,
      si.quantity AS quantity,
      si.unit_price AS unit_price,
      si.unit_price_pesewas AS unit_price_pesewas,
      si.quantity * si.unit_price_pesewas / 100.0 AS subtotal,
      s.date AS sale_date,
      COALESCE(s.reversal, s.status) AS status,
      c.name AS customer_name,
      u.username AS user_name,
      u.id AS user_id,
      s.created_at AS created_at
    FROM sale_items si
    JOIN sales s ON si.sales_id = s.id
    JOIN products p ON si.product_id = p.id
    JOIN customers c ON s.customer_id = c.id
    JOIN users u ON s.user_id = u.id`,
};

export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    `UPDATE sales SET date = COALESCE(${inIsoFormat("date")}, ${inIsoFormat("created_at")}, date, created_at)
     WHERE date IS NULL OR date NOT GLOB ${ISO_PATTERN}`,
  );
  for (const [name, target] of Object.entries(INDEXES)) {
    await knex.raw(`CREATE INDEX ${name} ON ${target}`);
  }

  // The cost at the time of older sales is not known. Today's is what the reports used.
  await knex.raw("ALTER TABLE sale_items ADD COLUMN cost_price_pesewas INTEGER");
  await knex.raw(
    `UPDATE sale_items SET cost_price_pesewas =
       (SELECT cost_price_pesewas FROM products WHERE id = sale_items.product_id)`,
  );

  await knex.schema.createTable("sales_month_totals", (table) => {
    table.string("tenant_id", 64).notNullable();
    table.string("user_id", 36).notNullable();
    table.string("month", 7).notNullable();
    table.integer("sales").notNullable();
    table.integer("revenue_pesewas").notNullable();
    table.primary(["tenant_id", "user_id", "month"]);
  });
  await knex.schema.createTable("product_sales_totals", (table) => {
    table.string("tenant_id", 64).notNullable();
    table.string("user_id", 36).notNullable();
    table.string("product_id", 36).notNullable();
    table.integer("quantity").notNullable();
    table.integer("revenue_pesewas").notNullable();
    table.primary(["tenant_id", "user_id", "product_id"]);
  });
  await knex.raw(`
    INSERT INTO sales_month_totals
    SELECT tenant_id, user_id, substr(date, 1, 7), COUNT(0), SUM(COALESCE(total_amount_pesewas, 0))
    FROM sales WHERE status = 'completed' GROUP BY 1, 2, 3`);
  await knex.raw(`
    INSERT INTO product_sales_totals
    SELECT s.tenant_id, s.user_id, i.product_id, SUM(i.quantity),
           SUM(i.quantity * COALESCE(i.unit_price_pesewas, 0))
    FROM sale_items i JOIN sales s ON s.id = i.sales_id
    WHERE s.status = 'completed' GROUP BY 1, 2, 3`);
  for (const [name, definition] of Object.entries(TRIGGERS)) {
    await knex.raw(`CREATE TRIGGER ${name} ${definition}`);
  }

  for (const [name, query] of Object.entries(VIEWS)) {
    await knex.raw(`DROP VIEW ${name}`);
    await knex.raw(`CREATE VIEW ${name} AS ${query}`);
  }
  // Gave wrong numbers, because it multiplied orders by sales. Nothing uses it.
  await knex.raw("DROP VIEW v_product_sales_performance");
}

export async function down(knex: Knex): Promise<void> {
  for (const name of Object.keys(TRIGGERS)) await knex.raw(`DROP TRIGGER ${name}`);
  for (const name of Object.keys(VIEWS)) await knex.raw(`DROP VIEW ${name}`);
  await knex.schema.dropTable("product_sales_totals");
  await knex.schema.dropTable("sales_month_totals");
  await knex.raw("ALTER TABLE sale_items DROP COLUMN cost_price_pesewas");
  for (const name of Object.keys(INDEXES)) await knex.raw(`DROP INDEX ${name}`);
  await createTenantScopedViews(knex);
  await reportingViews.up(knex);
  // The dates stay in the new format, which the previous version writes and reads too.
}
