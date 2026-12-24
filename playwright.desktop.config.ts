import { defineConfig } from "@playwright/test";

/** Tests an installed desktop app. Set DESKTOP_APP to its program file. */
export default defineConfig({
  testDir: "./e2e/desktop",
  workers: 1,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  reporter: "list",
});
