import "server-only";
import type { Knex } from "knex";
import db from "@/db/knex";
import type { searchParamsCache } from "@/lib/searchparams";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import type {
  AuditLogView,
  CustomerInfoView,
  InventoryInfoView,
  ProductCatalogView,
  SaleSummaryView,
  SupplierInfoView,
  User,
} from "@/types/globals";

/** The page of a list that the address bar asks for. */
export type ListParams = ReturnType<typeof searchParamsCache.all>;

export interface ListViewer {
  id: string;
  tenant_id?: string | null;
  role?: string | null;
}

interface ListRows {
  sales: SaleSummaryView;
  products: ProductCatalogView;
  inventory: InventoryInfoView;
  customers: CustomerInfoView;
  suppliers: SupplierInfoView;
  logs: AuditLogView;
  users: User;
}

export type ListName = keyof ListRows;

interface ListDefinition {
  from: string;
  /** The columns of a row, each with the SQL that it comes from. The list can be sorted by them. */
  columns: Record<string, string>;
  /** Every word of a search has to be in one of these. */
  search: string[];
  /** Newest first, unless the person sorts the list. */
  newest: string;
  /** Tells rows with the same date apart, so that no row is on two pages. */
  key: string;
  category?: string;
  date?: string;
  only?: (query: Knex.QueryBuilder, viewer: ListViewer) => void;
  access?: "admin" | "own-rows";
}

/** A column that has the same name in the database. */
const same = (...names: string[]) => Object.fromEntries(names.map((name) => [name, name]));

const LISTS: Record<ListName, ListDefinition> = {
  sales: {
    from: "v_sale_summary",
    columns: same(
      "sale_id",
      "receipt_number",
      "customer_name",
      "phonenumber",
      "user_name",
      "sale_date",
      "total_amount",
      "payment_mode",
      "status",
      "item_count",
      "created_at",
      "updated_at",
    ),
    search: ["customer_name", "phonenumber", "user_name", "receipt_number"],
    newest: "sale_date",
    key: "sale_id",
    category: "customer_name",
    date: "sale_date",
    only: (query) => query.where("stored_status", "completed"),
    access: "own-rows",
  },
  products: {
    from: "v_product_catalog",
    columns: {
      id: "product_id",
      name: "product_name",
      created_by: "user_name",
      ...same(
        "description",
        "cost_price",
        "unit_price",
        "stock_quantity",
        "stock_value",
        "category_name",
        "photo_url",
        "category_id",
        "barcode",
        "user_id",
        "active",
        "created_at",
        "updated_at",
      ),
    },
    search: ["product_name", "description", "category_name", "barcode"],
    newest: "created_at",
    key: "product_id",
    category: "category_name",
  },
  inventory: {
    from: "v_inventory_product_details",
    columns: {
      category: "category_name",
      restocked_quantity: "restock_quantity",
      ...same(
        "inventory_id",
        "restock_date",
        "product_id",
        "product_name",
        "category_name",
        "supplier_name",
        "unit_price",
        "cost_price",
        "restock_quantity",
        "current_stock",
        "user_name",
      ),
    },
    search: ["product_name", "category_name", "supplier_name"],
    newest: "restock_date",
    key: "inventory_id",
    category: "category_name",
  },
  customers: {
    from: "v_customer_info",
    columns: {
      id: "customer_id",
      name: "customer_name",
      ...same("email", "address", "phonenumber", "user_id", "user_name", "created_at", "updated_at"),
    },
    search: ["customer_name", "user_name", "phonenumber", "email"],
    newest: "created_at",
    key: "customer_id",
  },
  suppliers: {
    from: "v_supplier_info",
    columns: {
      id: "supplier_id",
      name: "supplier_name",
      ...same(
        "email",
        "company_name",
        "address",
        "phonenumber",
        "user_id",
        "user_name",
        "created_at",
        "updated_at",
        "is_active",
      ),
    },
    search: ["supplier_name", "company_name", "phonenumber", "email"],
    newest: "created_at",
    key: "supplier_id",
  },
  logs: {
    from: "v_audit_logs",
    columns: same(
      "id",
      "user_id",
      "user_name",
      "entity_type",
      "entity_id",
      "action",
      "old_values",
      "new_values",
      "ip_address",
      "user_agent",
      "created_at",
    ),
    search: ["entity_type", "action", "user_name"],
    newest: "created_at",
    key: "id",
    category: "entity_type",
    access: "own-rows",
  },
  users: {
    from: "users",
    columns: {
      fullname: "firstname || ' ' || lastname",
      ...same(
        "id",
        "tenant_id",
        "firstname",
        "lastname",
        "username",
        "phonenumber",
        "email",
        "role",
        "failed_login_attempts",
        "locked_until",
        "created_at",
        "updated_at",
      ),
    },
    search: ["firstname", "lastname", "username", "email", "phonenumber", "role"],
    newest: "created_at",
    key: "id",
    category: "role",
    only: (query, viewer) => query.whereNot("id", viewer.id),
    access: "admin",
  },
};

const MAX_PAGE_SIZE = 100;
/** Rows of one request of an export, and of the whole export. */
export const EXPORT_BATCH = 2_000;
export const EXPORT_LIMIT = 20_000;
const LOW_STOCK = 5;

export const isListName = (name: unknown): name is ListName =>
  typeof name === "string" && Object.hasOwn(LISTS, name);

const choices = (value: string | null) => (value ? value.split(".").filter(Boolean) : []);

/** The first and last moment of the chosen days. Shops and server both use Ghana's time, UTC. */
function days(range: ListParams["date"]): { from?: string; to?: string } {
  const start = range?.from ? new Date(range.from) : undefined;
  const end = range?.to ? new Date(range.to) : undefined;
  start?.setUTCHours(0, 0, 0, 0);
  end?.setUTCHours(23, 59, 59, 999);
  return { from: start?.toISOString(), to: end?.toISOString() };
}

function filtered(name: ListName, viewer: ListViewer, params: ListParams): Knex.QueryBuilder {
  const list = LISTS[name];
  const query = db(list.from).where("tenant_id", viewer.tenant_id || DEFAULT_TENANT_ID);
  list.only?.(query, viewer);
  if (list.access === "own-rows" && viewer.role !== "admin") query.where("user_id", viewer.id);

  const categories = choices(name === "users" ? params.role : params.categories);
  if (list.category && categories.length > 0) query.whereIn(list.category, categories);

  if (name === "products" && params.stock === "in_stock") query.where("stock_quantity", ">", 0);
  if (name === "products" && params.stock === "low_stock") {
    query.whereBetween("stock_quantity", [0, LOW_STOCK]);
  }

  const { from, to } = list.date ? days(params.date) : {};
  if (list.date && from) query.where(list.date, ">=", from);
  if (list.date && to) query.where(list.date, "<=", to);

  for (const word of (params.q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    const pattern = `%${word.replace(/[\\%_]/g, "\\$&")}%`;
    query.where((any) => {
      for (const column of list.search) any.orWhereRaw("?? LIKE ? ESCAPE '\\'", [column, pattern]);
    });
  }
  return query;
}

async function rows<N extends ListName>(
  name: N,
  viewer: ListViewer,
  params: ListParams,
  limit: number,
  offset: number,
): Promise<ListRows[N][]> {
  const list = LISTS[name];
  const query = filtered(name, viewer, params)
    .select(
      Object.entries(list.columns).map(([alias, sql]) => db.raw(`${sql} AS ??`, [alias])),
    )
    .limit(limit)
    .offset(offset);
  const sortColumn = Object.hasOwn(list.columns, params.sortBy) ? list.columns[params.sortBy] : null;
  if (sortColumn) query.orderByRaw(`${sortColumn} ${params.sortOrder === "desc" ? "DESC" : "ASC"}`);
  return query.orderBy(list.newest, "desc").orderBy(list.key);
}

const mayRead = (name: ListName, viewer: ListViewer | null): viewer is ListViewer =>
  Boolean(viewer?.id) && (LISTS[name].access !== "admin" || viewer?.role === "admin");

export interface ListPage<Row> {
  records: Row[];
  total_records: number;
}

/** One page of a list, and how many rows the whole list has. */
export async function loadList<N extends ListName>(
  name: N,
  viewer: ListViewer | null,
  params: ListParams,
): Promise<ListPage<ListRows[N]>> {
  if (!mayRead(name, viewer)) return { records: [], total_records: 0 };
  const limit = Math.min(Math.max(1, params.limit), MAX_PAGE_SIZE);
  const [{ total }] = await (name === "sales"
    ? salesTotals(viewer, params).then(({ count }) => [{ total: count }])
    : filtered(name, viewer, params).count({ total: "*" }));
  const lastPage = Math.max(1, Math.ceil(Number(total) / limit));
  const page = Math.min(Math.max(1, params.page), lastPage);
  return {
    records: await rows(name, viewer, params, limit, (page - 1) * limit),
    total_records: Number(total),
  };
}

/** The next rows of an export. It has the same filters as the page, and the same limits on who sees what. */
export async function loadExportBatch(
  name: ListName,
  viewer: ListViewer | null,
  params: ListParams,
  offset: number,
): Promise<object[]> {
  if (!mayRead(name, viewer) || !Number.isInteger(offset) || offset < 0) return [];
  const limit = Math.min(EXPORT_BATCH, EXPORT_LIMIT - offset);
  return limit > 0 ? rows(name, viewer, params, limit, offset) : [];
}

/** How many sales the list has, and what they add up to. */
export async function salesTotals(
  viewer: ListViewer,
  params: ListParams,
): Promise<{ count: number; revenue: number }> {
  const { from, to } = days(params.date);
  const isPlain = !params.q?.trim() && !params.categories;
  let query: Knex.QueryBuilder;
  if (!isPlain) {
    query = filtered("sales", viewer, params)
      .count({ count: "*" })
      .sum({ revenue: "total_amount_pesewas" });
  } else {
    // The totals of each month are kept up to date, so all sales need no adding up.
    const allSales = !from && !to;
    query = allSales
      ? db("sales_month_totals").sum({ count: "sales", revenue: "revenue_pesewas" })
      : db("sales")
          .where("status", "completed")
          .count({ count: "*" })
          .sum({ revenue: "total_amount_pesewas" });
    query.where("tenant_id", viewer.tenant_id || DEFAULT_TENANT_ID);
    if (viewer.role !== "admin") query.where("user_id", viewer.id);
    if (from) query.where("date", ">=", from);
    if (to) query.where("date", "<=", to);
  }
  const [totals] = await query;
  return { count: Number(totals.count) || 0, revenue: (Number(totals.revenue) || 0) / 100 };
}
