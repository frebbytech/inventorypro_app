import { app, utilityProcess, type UtilityProcess } from "electron";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import getPort, { portNumbers } from "get-port";
import { getOrCreateLocalSecret } from "./helpers/local-secret";
import { log } from "./log";

const START_TIMEOUT_MS = 90_000;
/** Settings of the hosted server. On a developer's computer they must not reach the desktop app. */
const HOSTED_SETTINGS =
  /^(DATABASE_|TURSO_|FIREBASE_|GOOGLE_|VERCEL|JWT_SECRET$|ENCRYPTION_KEY$|SUPER_ADMIN_|INITIAL_ADMIN_|EXPO_|NODE_OPTIONS$)/;

let server: UtilityProcess | null = null;
let port = 0;

export function getServerUrl(): string {
  return `http://localhost:${port}`;
}

/** The shop's own data. It is kept when the app is updated. */
function dataFolder(...parts: string[]): string {
  const folder = path.join(app.getPath("userData"), ...parts);
  fs.mkdirSync(folder, { recursive: true });
  return folder;
}

function serverSettings(): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !HOSTED_SETTINGS.test(name)),
  );
  return {
    ...inherited,
    NODE_ENV: "production",
    PORT: String(port),
    // Only this computer can reach the server.
    HOSTNAME: "127.0.0.1",
    INVENTORYPRO_RUNTIME: "desktop",
    INVENTORYPRO_DESKTOP_SECRET: getOrCreateLocalSecret("server-secret"),
    CRON_SECRET: getOrCreateLocalSecret("cron-secret"),
    DATABASE_URL: pathToFileURL(path.join(dataFolder(), "inventory_pro.db")).href,
    INVENTORYPRO_IMAGES_DIR: dataFolder("images"),
    INVENTORYPRO_BACKUP_DIR: dataFolder("backups"),
  };
}

async function isHealthy(): Promise<boolean> {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    return answer.ok;
  } catch {
    return false;
  }
}

/**
 * Start the Next.js server with Electron's own Node, and wait until it answers. It updates the
 * database first. `onStop` is called when it stops later without `stopServer`.
 */
export async function startServer(onStop: () => void): Promise<void> {
  // The same port each time, so that what the browser window remembers is found again.
  port ||= await getPort({ port: portNumbers(3410, 3430), host: "127.0.0.1" });
  const folder = path.join(process.resourcesPath, "standalone");
  const child = utilityProcess.fork(path.join(folder, "server.js"), [], {
    cwd: folder,
    env: serverSettings(),
    serviceName: "Inventory Pro server",
    stdio: "pipe",
  });
  server = child;
  child.stdout?.on("data", (data) => log(`[server] ${data}`));
  child.stderr?.on("data", (data) => log(`[server] ${data}`));

  let hasStopped = false;
  let isReady = false;
  child.once("exit", (code) => {
    hasStopped = true;
    log(`The server stopped with code ${code}.`);
    if (isReady && server === child) onStop();
  });

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!hasStopped && Date.now() < deadline) {
    if (await isHealthy()) {
      isReady = true;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  stopServer();
  throw new Error(hasStopped ? "The server stopped while starting." : "The server did not answer.");
}

export function stopServer(): void {
  const child = server;
  server = null;
  child?.kill();
}

/** Send the end-of-day report if it is due, and do the other regular jobs. */
export async function runScheduledJobs(): Promise<void> {
  if (!server) return;
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/api/cron/eod-report`, {
      headers: { Authorization: `Bearer ${getOrCreateLocalSecret("cron-secret")}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!answer.ok) log(`The scheduled jobs answered ${answer.status}.`);
  } catch (error) {
    log(`The scheduled jobs failed: ${error}`);
  }
}
