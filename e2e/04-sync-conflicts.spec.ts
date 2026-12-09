import { expect, test } from "@playwright/test";
import {
  attachBrowserErrorCollector,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
  signInAsStoreAdmin,
} from "./helpers";

test.describe("Web Sync Conflict Resolution (Settings -> Sync Conflicts)", () => {
  test("displays mobile sync conflicts, auto-restocks deficit on Force Apply, discards blocked conflicts, and reconciles mobile cleanup", async ({
    page,
    request,
  }) => {
    const errors = attachBrowserErrorCollector(page);
    const suffix = Date.now().toString().slice(-6);
    const categoryName = `ConflictCat ${suffix}`;
    const productName = `ConflictWater ${suffix}`;
    const barcode = `899900${suffix}`;
    const saleMutationId = `e2e-sale-conflict-${suffix}`;
    const refundMutationId = `e2e-refund-conflict-${suffix}`;

    // 1. Obtain mobile access token for the default tenant admin
    const loginRes = await request.post("/api/mobile/v1/auth/login", {
      data: {
        usernameOrEmail: DEFAULT_ADMIN_USERNAME,
        password: DEFAULT_ADMIN_PASSWORD,
      },
    });
    expect(loginRes.status()).toBe(200);
    const loginJson = await loginRes.json();
    const mobileToken = String(loginJson.token || "");
    expect(mobileToken.length).toBeGreaterThan(20);

    // 2. Create category & low-stock product (stock=2, unitPrice=40)
    await signInAsStoreAdmin(page);
    await page.goto("/admin/product-category", {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("button", { name: /add category/i }).click();
    await page.locator("#name").fill(categoryName);
    await page.locator("#description").fill("E2E sync conflict test category");
    await page.getByRole("button", { name: /create category/i }).click();
    await expect(page.getByText(categoryName).first()).toBeVisible({
      timeout: 15_000,
    });

    await page.goto("/admin/product", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /add product/i }).click();
    await page.getByPlaceholder("Product name here").fill(productName);
    await page
      .getByPlaceholder("e.g. 8901234567890 or scan barcode")
      .fill(barcode);
    await page.getByRole("combobox").click();
    await page.getByRole("option", { name: categoryName }).click();
    await page.getByPlaceholder("Stock quantity").fill("2");
    await page.getByPlaceholder("Cost price").fill("20");
    await page.getByPlaceholder("Unit price").fill("40");
    await page
      .getByPlaceholder("Enter product description")
      .fill("Low stock product for E2E sync conflict resolution test.");

    const productDialog = page.getByRole("dialog");
    await productDialog.getByRole("button", { name: /add product/i }).click();
    await expect(productDialog).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText(productName).first()).toBeVisible({
      timeout: 15_000,
    });

    // Resolve the created product's ID from mobile products endpoint
    const prodRes = await request.get(
      `/api/mobile/v1/products?q=${encodeURIComponent(barcode)}`,
      {
        headers: { Authorization: `Bearer ${mobileToken}` },
      },
    );
    expect(prodRes.status()).toBe(200);
    const prodList = (await prodRes.json()) as Array<{
      id?: string;
      barcode?: string;
      name?: string;
      stockQuantity?: number;
    }>;
    const createdProduct = prodList.find(
      (p) => p.barcode === barcode || p.name === productName,
    );
    expect(createdProduct?.id).toBeTruthy();
    if (!createdProduct?.id) {
      throw new Error("Created product was not returned by /api/mobile/v1/products");
    }
    const productId = String(createdProduct.id);

    // 3. Report a low-stock offline sale conflict (requesting 5 units vs 2 in stock -> deficit +3)
    // and an unsupported sale:refund conflict via the mobile reporting API
    const reportRes = await request.post("/api/mobile/v1/sync/conflicts/report", {
      headers: { Authorization: `Bearer ${mobileToken}` },
      data: {
        items: [
          {
            clientMutationId: saleMutationId,
            entityType: "sale",
            operation: "create",
            endpoint: "/api/mobile/v1/sales",
            method: "POST",
            payloadJson: JSON.stringify({
              items: [{ productId, quantity: 5 }],
              customerName: `E2E Walk-in ${suffix}`,
              paymentMode: "cash",
              applyTax: false,
            }),
            conflictReason: `Insufficient stock for ${productName} (available: 2, requested: 5).`,
            httpStatus: 409,
          },
          {
            clientMutationId: refundMutationId,
            entityType: "sale",
            operation: "refund",
            endpoint: `/api/mobile/v1/sales/nonexistent-${suffix}/refund`,
            method: "POST",
            payloadJson: JSON.stringify({ reason: "Duplicate receipt" }),
            conflictReason: "Original sale has already been refunded.",
            httpStatus: 409,
          },
        ],
      },
    });
    expect(reportRes.status()).toBe(200);

    // 4. Open /admin/settings and click the Sync Conflicts tab
    await page.goto("/admin/settings", { waitUntil: "domcontentloaded" });
    const syncConflictsTab = page.getByRole("tab", {
      name: /sync conflicts/i,
    });
    await expect(syncConflictsTab).toBeVisible({ timeout: 15_000 });
    await syncConflictsTab.click();

    await expect(
      page.getByRole("heading", { name: /mobile sync conflicts/i }),
    ).toBeVisible({ timeout: 15_000 });

    // Confirm both conflicts and live deficit breakdown are rendered
    await expect(page.getByText(productName).first()).toBeVisible();
    await expect(page.getByText("+3").first()).toBeVisible();

    const applyButton = page.getByRole("button", {
      name: /auto-restock \(\+3\) & apply/i,
    });
    await expect(applyButton).toBeVisible();
    await applyButton.click();

    const confirmDialog = page.getByRole("alertdialog");
    await expect(confirmDialog).toBeVisible();
    await confirmDialog
      .locator("#conflict-resolution-note")
      .fill("Verified physical shelf stock during E2E test");
    await confirmDialog.getByRole("button", { name: /confirm & apply/i }).click();

    await expect(confirmDialog).toBeHidden({ timeout: 15_000 });
    await expect(
      page.getByText(/conflict force-applied cleanly/i).first(),
    ).toBeVisible({ timeout: 15_000 });

    // 5. Discard the unsupported refund conflict
    const discardButtons = page.getByRole("button", { name: /^discard$/i });
    await expect(discardButtons.first()).toBeVisible();
    await discardButtons.first().click();

    const discardDialog = page.getByRole("alertdialog");
    await expect(discardDialog).toBeVisible();
    await discardDialog
      .getByRole("button", { name: /discard conflict/i })
      .click();
    await expect(discardDialog).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText(/conflict discarded/i).first()).toBeVisible({
      timeout: 15_000,
    });

    // 6. Verify mobile reconciliation sees both mutations as resolved ('applied' and 'discarded')
    const reconcileRes = await request.post(
      "/api/mobile/v1/sync/conflicts/report",
      {
        headers: { Authorization: `Bearer ${mobileToken}` },
        data: {
          reconcileMutationIds: [saleMutationId, refundMutationId],
        },
      },
    );
    expect(reconcileRes.status()).toBe(200);
    const reconcileJson = await reconcileRes.json();
    expect(reconcileJson.resolvedMutations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          clientMutationId: saleMutationId,
          status: "applied",
        }),
        expect.objectContaining({
          clientMutationId: refundMutationId,
          status: "discarded",
        }),
      ]),
    );

    // 7. Verify product final stock is 0 (2 + 3 auto-restocked - 5 sold)
    const updatedProdRes = await request.get(
      `/api/mobile/v1/products?q=${encodeURIComponent(barcode)}`,
      {
        headers: { Authorization: `Bearer ${mobileToken}` },
      },
    );
    expect(updatedProdRes.status()).toBe(200);
    const updatedProdList = (await updatedProdRes.json()) as Array<{
      id?: string;
      stockQuantity?: number;
    }>;
    const updatedProduct = updatedProdList.find((p) => p.id === productId);
    expect(updatedProduct?.stockQuantity).toBe(0);

    errors.assertNoFatalErrors("Settings -> Sync Conflicts resolution flow");
  });
});
