import { app, BrowserWindow, dialog, Menu, shell } from "electron";
import path from "node:path";
import { registerAllIpcHandlers } from "./handlers";
import { createdWindow } from "./helpers/create-window";
import { getLogPath, log, trimLog } from "./log";
import { getServerUrl, runScheduledJobs, startServer, stopServer } from "./server";
import { installUpdate, startUpdates } from "./updates";

const JOBS_EVERY_MS = 15 * 60 * 1000;
const isDevelopment = process.env.NODE_ENV === "development";
const appUrl = () => (isDevelopment ? "http://localhost:3000" : getServerUrl());

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let isUpdating = false;

/** Start the server, and offer another try when that fails. False when the person gives up. */
async function startServerOrAsk(): Promise<boolean> {
  for (;;) {
    try {
      await startServer(() => void handleServerStop());
      return true;
    } catch (error) {
      log(`Could not start: ${error}`);
      const { response } = await dialog.showMessageBox({
        type: "error",
        buttons: ["Try again", "Show the log file", "Close"],
        defaultId: 0,
        cancelId: 2,
        title: "Inventory Pro could not start",
        message: "Inventory Pro could not start.",
        detail:
          "Your sales are safe on this computer. Try again. If it keeps failing, send the log file to support.",
      });
      if (response === 1) shell.showItemInFolder(getLogPath());
      if (response === 2) return false;
    }
  }
}

async function handleServerStop(): Promise<void> {
  if (isQuitting) return;
  if (await startServerOrAsk()) mainWindow?.reload();
  else quitNow();
}

function quitNow(): void {
  isQuitting = true;
  app.quit();
}

function createWindow(): void {
  const window = createdWindow("/", {
    width: 1200,
    height: 800,
    show: false,
    titleBarStyle: "hiddenInset",
    titleBarOverlay: { color: "#ffffff", symbolColor: "#000000", height: 35 },
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  mainWindow = window;

  // The window has access to the printers, so it only ever shows the app itself.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== new URL(appUrl()).origin) event.preventDefault();
  });

  window.on("close", async (event) => {
    if (isQuitting) return;
    event.preventDefault();
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      buttons: ["Close", "Stay"],
      defaultId: 1,
      cancelId: 1,
      title: "Close Inventory Pro",
      message: "Close Inventory Pro?",
      detail: "A sale that you have not completed is lost.",
    });
    if (response === 0) quitNow();
  });
  window.on("closed", () => {
    mainWindow = null;
  });

  if (isDevelopment) window.webContents.openDevTools();
  void window.loadURL(appUrl());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });

  void app.whenReady().then(async () => {
    trimLog();
    log(`Inventory Pro ${app.getVersion()} is starting.`);
    Menu.setApplicationMenu(null);
    registerAllIpcHandlers(appUrl);

    if (!isDevelopment && !(await startServerOrAsk())) {
      quitNow();
      return;
    }
    createWindow();

    void runScheduledJobs();
    setInterval(() => void runScheduledJobs(), JOBS_EVERY_MS);
    startUpdates(
      () => mainWindow,
      () => {
        isUpdating = true;
        quitNow();
      },
    );
  });

  app.on("window-all-closed", () => app.quit());

  // Closing the app often means that the shop closes too, so the report may be due now.
  let isDone = false;
  app.on("before-quit", (event) => {
    isQuitting = true;
    if (isDone) return;
    event.preventDefault();
    mainWindow?.hide();
    void runScheduledJobs().finally(() => {
      isDone = true;
      stopServer();
      if (isUpdating) installUpdate();
      else app.quit();
    });
  });
}
