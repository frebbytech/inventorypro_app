import { app, dialog, type BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import { autoUpdater } from "electron-updater";
import { log } from "./log";

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * Download new versions in the background and ask before installing. Without an answer, the new
 * version is installed when the app is closed.
 */
export function startUpdates(getWindow: () => BrowserWindow | null, restart: () => void): void {
  // Only the installer adds this file, which says where new versions are.
  if (!fs.existsSync(path.join(process.resourcesPath, "app-update.yml"))) return;

  autoUpdater.logger = null;
  autoUpdater.on("error", (error) => log(`Could not check for a new version: ${error.message}`));
  autoUpdater.on("update-downloaded", async ({ version }) => {
    log(`Version ${version} is ready. This is ${app.getVersion()}.`);
    const window = getWindow();
    if (!window) return;
    const { response } = await dialog.showMessageBox(window, {
      type: "info",
      buttons: ["Restart now", "Later"],
      defaultId: 1,
      cancelId: 1,
      title: "New version",
      message: `Inventory Pro ${version} is ready.`,
      detail: "Finish your current sale first. If you choose Later, it is installed when you close the app.",
    });
    if (response === 0) restart();
  });

  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, CHECK_EVERY_MS);
}

export function installUpdate(): void {
  autoUpdater.quitAndInstall();
}
