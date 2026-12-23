import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";

/**
 * A secret made once for this computer and kept with the app's data. It stays the
 * same across restarts, so people stay signed in and saved credentials stay readable.
 */
export function getOrCreateLocalSecret(
  name: "cron-secret" | "server-secret",
): string {
  const secretPath = join(app.getPath("userData"), `${name}.json`);
  if (existsSync(secretPath)) {
    return JSON.parse(readFileSync(secretPath, "utf-8")).secret;
  }
  const secret = randomBytes(32).toString("hex");
  writeFileSync(secretPath, JSON.stringify({ secret }), { mode: 0o600 });
  return secret;
}
