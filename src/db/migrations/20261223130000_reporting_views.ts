import type { Knex } from "knex";
import { createTenantScopedViews } from "./legacy/tenant-schema";

/**
 * The same views, adding up whole pesewas and showing refunded and cancelled sales as
 * such. They still give amounts in cedis, next to the columns in pesewas.
 */
const VIEWS: Record<string, string> = {
  v_product_catalog: `
    SELECT
      p.id AS product_id,
      p.tenant_id AS tenant_id,
      p.name AS product_name,
      p.description AS description,
      p.photo_url AS photo_url,
      p.barcode AS barcode,
      p.cost_price AS cost_price,
      p.cost_price_pesewas AS cost_price_pesewas,
      p.unit_price AS unit_price,
      p.unit_price_pesewas AS unit_price_pesewas,
      p.stock_quantity * p.unit_price_pesewas / 100.0 AS stock_value,
      p.stock_quantity AS stock_quantity,
      p.low_stock_threshold AS low_stock_threshold,
      p.version AS version,
      pc.name AS category_name,
      pc.id AS category_id,
      u.username AS user_name,
      u.id AS user_id,
      p.is_active AS active,
      p.created_at AS created_at,
      p.updated_at AS updated_at
    FROM products p
    JOIN product_categories pc ON p.category_id = pc.id
    JOIN users u ON p.user_id = u.id`,
  v_sales_summary: `
    SELECT
      s.tenant_id AS tenant_id,
      CAST(s.date AS DATE) AS sale_date,
      COUNT(0) AS total_sales,
      SUM(s.total_amount_pesewas) / 100.0 AS total_revenue
    FROM sales s
    WHERE s.status = 'completed'
    GROUP BY s.tenant_id, CAST(s.date AS DATE)`,
  v_sale_items_detail: `
    SELECT
      si.id AS sale_item_id,
      s.tenant_id AS tenant_id,
      s.id AS sale_id,
      si.product_id AS product_id,
      p.name AS product_name,
      p.cost_price AS cost_price,
      p.cost_price_pesewas AS cost_price_pesewas,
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
      s.details AS details,
      COALESCE(si.total_items, 0) AS item_count,
      s.created_at AS created_at,
      s.updated_at AS updated_at
    FROM sales s
    JOIN customers c ON s.customer_id = c.id
    JOIN users u ON s.user_id = u.id
    LEFT JOIN (
      SELECT sales_id, COUNT(0) AS total_items
      FROM sale_items
      GROUP BY sales_id
    ) si ON s.id = si.sales_id`,
};

export async function up(knex: Knex): Promise<void> {
  for (const [name, query] of Object.entries(VIEWS)) {
    await knex.raw(`DROP VIEW IF EXISTS ${name}`);
    await knex.raw(`CREATE VIEW ${name} AS ${query}`);
  }
}

export async function down(knex: Knex): Promise<void> {
  await createTenantScopedViews(knex);
}
