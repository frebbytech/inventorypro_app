import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron, expect, test, type ElectronApplication } from "@playwright/test";
import { signInAsStoreAdmin } from "../helpers";
import { sellAndRefund } from "../sell-and-refund";

const executablePath = process.env.DESKTOP_APP ?? "dist/linux-unpacked/inventorypro";
const PASSWORD = "First-shop-2026";

/** Settings of a developer that must not reach the app, and no Node.js to be found. */
const env = {
  ...process.env,
  PATH: "",
  DATABASE_URL: "file:./must-not-be-used.db",
  JWT_SECRET: "must-not-be-used-must-not-be-used",
} as Record<string, string>;

test("a new shop sets up its store, sells, refunds, and finds everything back", async () => {
  // A space and an accent, as in many Windows user names.
  const data = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "shop-")), "Ama Ménsah");
  const args = [
    `--user-data-dir=${data}`,
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
  ];
  let app: ElectronApplication | undefined;
  const start = async () => {
    app = await _electron.launch({ executablePath, args, env, timeout: 100_000 });
    return app.firstWindow({ timeout: 100_000 });
  };

  try {
    let page = await start();
    await expect(page.getByRole("heading", { name: "Set up your store" })).toBeVisible();
    await page.getByLabel("Store name").fill("Ama Provisions");
    await page.getByLabel("Username").fill("ama");
    await page.getByLabel("Email address").fill("ama@example.com");
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Repeat the password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create store" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/auth"));

    await sellAndRefund(page);
    expect(await page.evaluate(() => (window as any).api.printer.getPrinters())).toBeInstanceOf(
      Array,
    );

    await app!.evaluate(({ app: electron }) => electron.exit());
    page = await start();
    // Still signed in, with the same store.
    await expect(page).not.toHaveURL(/auth/);
    await page.context().clearCookies();
    await signInAsStoreAdmin(page, { usernameOrEmail: "ama", password: PASSWORD });
    // The product is still there, with the refunded bottle back in stock.
    await page.goto(new URL("/sales", page.url()).href);
    await expect(page.getByText("20 in stock")).toBeVisible();

    expect(fs.existsSync(path.join(data, "inventory_pro.db"))).toBe(true);
    expect(fs.readdirSync(path.join(data, "backups"))).toHaveLength(1);
  } finally {
    await app?.evaluate(({ app: electron }) => electron.exit()).catch(() => {});
    const log = path.join(data, "app.log");
    if (fs.existsSync(log)) console.log(fs.readFileSync(log, "utf8").slice(-4000));
  }
});
