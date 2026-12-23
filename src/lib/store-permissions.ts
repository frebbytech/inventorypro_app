import "server-only";
import type { Knex } from "knex";
import { HttpStatusError } from "@/lib/mobile-error";

export interface StorePermissions {
  canRefund: boolean;
  canAdjustStock: boolean;
  discountLimitPercent: number;
}

export const DEFAULT_DISCOUNT_LIMIT_PERCENT = 10;

const FULL_ACCESS: StorePermissions = {
  canRefund: true,
  canAdjustStock: true,
  discountLimitPercent: 100,
};

/** Admins can do everything. Each store decides what its cashiers can do. */
export async function getStorePermissions(
  connection: Knex | Knex.Transaction,
  tenantId: string,
  role: string | undefined,
): Promise<StorePermissions> {
  if (role === "admin") return FULL_ACCESS;
  const settings = await connection("settings")
    .where("tenant_id", tenantId)
    .first(
      "members_can_refund",
      "members_can_adjust_stock",
      "member_discount_limit_percent",
    );
  return {
    canRefund: Boolean(Number(settings?.members_can_refund ?? 0)),
    canAdjustStock: Boolean(Number(settings?.members_can_adjust_stock ?? 0)),
    discountLimitPercent: Number(
      settings?.member_discount_limit_percent ?? DEFAULT_DISCOUNT_LIMIT_PERCENT,
    ),
  };
}

export async function requireStorePermission(
  connection: Knex | Knex.Transaction,
  tenantId: string,
  role: string | undefined,
  permission: "canRefund" | "canAdjustStock",
): Promise<void> {
  const permissions = await getStorePermissions(connection, tenantId, role);
  if (permissions[permission]) return;
  throw new HttpStatusError(
    permission === "canRefund"
      ? "Ask an admin to refund or cancel this sale."
      : "Ask an admin to change the stock count.",
    403,
  );
}
