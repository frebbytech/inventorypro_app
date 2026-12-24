import { defineConfig } from "@playwright/test";
import { resolveChromiumExecutablePath } from "./e2e/chromium";
import { cleanupE2EDatabaseFiles } from "./e2e/database-files";

const executablePath = resolveChromiumExecutablePath();
const baseURL = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:3100";

// Playwright starts the web server before globalSetup, so an old database has to be
// deleted here, before the server opens it. Workers load this file too, during the tests.
if (process.env.TEST_WORKER_INDEX === undefined) cleanupE2EDatabaseFiles();

export default defineConfig({
  testDir: "./e2e",
  testIgnore: ["desktop/**", "phone/**"],
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
  ],
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "off",
    viewport: { width: 1280, height: 800 },
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
  webServer: {
    command: "npx next dev -p 3100 -H 127.0.0.1",
    url: `${baseURL}/auth/sign-in`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      PORT: "3100",
      DATABASE_URL: "./e2e/.e2e_test.db",
      NEXT_DIST_DIR: ".next-e2e",
      DISABLE_EXPO_PUSH: "true",
      JWT_SECRET:
        process.env.JWT_SECRET || "e2e-playwright-secret-key-at-least-32-chars",
      SUPER_ADMIN_USERNAME: process.env.SUPER_ADMIN_USERNAME || "superadmin",
      SUPER_ADMIN_PASSWORD:
        process.env.SUPER_ADMIN_PASSWORD || "SuperAdmin123!",
    },
  },
});
