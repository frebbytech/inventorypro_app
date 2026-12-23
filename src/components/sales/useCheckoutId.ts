import { useCallback, useRef } from "react";
import type { CartItem } from "@/types/globals";
import { generateId } from "@/utils/generator";

/**
 * An ID for each checkout. Trying the same cart again after a lost connection
 * reuses it, so the server can tell a second try from a second sale. Call
 * `finishCheckout` once the sale is saved.
 */
export function useCheckoutId() {
  const current = useRef<{ cart: string; id: string } | null>(null);

  const getCheckoutId = useCallback((cartItems: CartItem[]): string => {
    const cart = JSON.stringify(
      cartItems.map((item) => [item.id, item.quantity, item.unit_price]),
    );
    if (current.current?.cart !== cart) {
      current.current = { cart, id: generateId() };
    }
    return current.current.id;
  }, []);

  const finishCheckout = useCallback(() => {
    current.current = null;
  }, []);

  return { getCheckoutId, finishCheckout };
}
