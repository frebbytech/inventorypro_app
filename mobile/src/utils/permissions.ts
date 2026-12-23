import type { StoreProfile } from "@/types/domain";

export const DEFAULT_DISCOUNT_LIMIT_PERCENT = 10;

export interface StaffPermissions {
  canRefund: boolean;
  canAdjustStock: boolean;
  discountLimitPercent: number;
}

type StoreRules = Pick<
  StoreProfile,
  "membersCanRefund" | "membersCanAdjustStock" | "memberDiscountLimitPercent"
>;

/** Admins can do everything. The store's settings decide what cashiers can do. */
export function getStaffPermissions(
  role: "admin" | "member" | undefined,
  store: StoreRules | null | undefined,
): StaffPermissions {
  if (role === "admin") {
    return { canRefund: true, canAdjustStock: true, discountLimitPercent: 100 };
  }
  return {
    canRefund: store?.membersCanRefund ?? false,
    canAdjustStock: store?.membersCanAdjustStock ?? false,
    discountLimitPercent:
      store?.memberDiscountLimitPercent ?? DEFAULT_DISCOUNT_LIMIT_PERCENT,
  };
}

export function isDiscountAboveLimit(
  discount: number,
  subtotal: number,
  limitPercent: number,
): boolean {
  return Math.round(discount * 100) * 100 > Math.round(subtotal * 100) * limitPercent;
}
