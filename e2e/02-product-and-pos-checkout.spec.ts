import { test } from "@playwright/test";
import { attachBrowserErrorCollector, signInAsStoreAdmin } from "./helpers";
import { sellAndRefund } from "./sell-and-refund";

test.describe("Catalog Setup & End-to-End POS Checkout", () => {
  test("creates a category and product, adds to POS cart, completes payment, and updates stock", async ({
    page,
  }) => {
    const errors = attachBrowserErrorCollector(page);

    await signInAsStoreAdmin(page);
    await sellAndRefund(page);

    errors.assertNoFatalErrors("product creation, POS checkout, and refund");
  });
});
