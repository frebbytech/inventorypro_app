import { expect, test, type Page } from "@playwright/test";
import { DEFAULT_ADMIN_PASSWORD, DEFAULT_ADMIN_USERNAME } from "../helpers";

async function signIn(page: Page, password = DEFAULT_ADMIN_PASSWORD) {
  await page.goto("/");
  await page.getByText("Skip", { exact: true }).click();
  await page.getByRole("tab", { name: "Cloud Sync" }).click();
  await page.getByLabel("Username or Email").fill(DEFAULT_ADMIN_USERNAME);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
  if (password === DEFAULT_ADMIN_PASSWORD)
    await expect(page.getByText("Today's revenue")).toBeVisible();
}

async function fillCart(page: Page, product: string) {
  await page.goto("/sales/new");
  await page.getByRole("button", { name: `Add ${product} to cart` }).click();
  await page.getByRole("button", { name: /Open sales cart/ }).click();
}

test("signs in, sells, and uploads a sale that was made offline", async ({
  page,
  context,
  browser,
}) => {
  const product = "Milk 170g";

  // 1. Sign in
  await signIn(page, "wrong-password");
  await expect(page.getByText(/invalid|incorrect|wrong/i).first()).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(DEFAULT_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page.getByText("Today's revenue")).toBeVisible();

  // 2. Add a product and sell one
  await page.goto("/product/new");
  await page.getByLabel("Product Name").fill(product);
  await page.getByPlaceholder("Or type a new category name...").fill("Drinks");
  await page.getByLabel("Cost Price (GHS)").fill("10");
  await page.getByLabel("Selling Price (GHS)").fill("15");
  await page.getByLabel("Opening Stock").fill("20");
  await page.getByRole("button", { name: "Save Product" }).click();
  await expect(page.getByText("20 in stock")).toBeVisible();
  await fillCart(page, product);
  await page.getByRole("button", { name: /^Record Sale/ }).click();
  await expect(page.getByText(/^RCP-\S+$/).first()).toBeVisible();

  // 3. Sell one without internet
  await fillCart(page, product);
  await context.setOffline(true);
  await page.getByRole("button", { name: /^Record Sale/ }).click();
  await expect(page.getByText(/^RCP-\S+$/).first()).toBeVisible();
  const receiptNumber = await page
    .getByText(/^RCP-\S+$/)
    .first()
    .innerText();

  // 4. With the connection back, the sale uploads by itself
  await context.setOffline(false);
  await page.goto("/sync-queue");
  await expect(page.getByText("All Offline Changes Synced")).toBeVisible();

  // 5. The server, asked by a phone that never made the sale, knows both
  const other = await browser.newPage({ baseURL: "http://localhost:3110" });
  await signIn(other);
  await other.goto("/sales");
  await expect(other.getByText(receiptNumber, { exact: true })).toBeVisible();
  await other.goto("/inventory");
  await expect(other.getByText("18 in stock")).toBeVisible();
});
