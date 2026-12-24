import fs from "node:fs";
import { defineConfig } from "@playwright/test";
import { resolveChromiumExecutablePath } from "./e2e/chromium";

const DATABASE = "./e2e/.e2e_phone.db";
// Before the server opens it. Workers load this file too, during the tests.
if (process.env.TEST_WORKER_INDEX === undefined) {
  for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(DATABASE + suffix, { force: true });
}

/**
 * The phone app in a browser, with a real server. It covers the screens, the local
 * database and the uploads, but not the camera, printers and other phone hardware.
 */
export default defineConfig({
  testDir: "./e2e/phone",
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3110",
    viewport: { width: 375, height: 760 },
    screenshot: "only-on-failure",
    actionTimeout: 15_000,
    launchOptions: { executablePath: resolveChromiumExecutablePath() },
  },
  webServer: [
    {
      command: "npx next dev -p 3101 -H 127.0.0.1",
      url: "http://127.0.0.1:3101/api/health",
      timeout: 120_000,
      env: {
        ...process.env,
        DATABASE_URL: DATABASE,
        NEXT_DIST_DIR: ".next-e2e",
        DISABLE_EXPO_PUSH: "true",
        JWT_SECRET: "e2e-playwright-secret-key-at-least-32-chars",
      } as Record<string, string>,
    },
    { command: "node e2e/phone/serve.mjs", url: "http://localhost:3110/" },
  ],
});
