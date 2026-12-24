import type { IpcMainInvokeEvent } from "electron";
import { registerPrinterHandlers } from "./printerHandlers";
import { registerThemeHandlers } from "./themeHandlers";

/** Refuse a request that does not come from a page of the app itself. */
export type AssertOwnPage = (event: IpcMainInvokeEvent) => void;

export function registerAllIpcHandlers(getAppUrl: () => string): void {
  const assertOwnPage: AssertOwnPage = (event) => {
    const url = event.senderFrame?.url;
    if (!url || new URL(url).origin !== new URL(getAppUrl()).origin) {
      throw new Error("This page may not use the desktop app.");
    }
  };
  registerPrinterHandlers(assertOwnPage);
  registerThemeHandlers(assertOwnPage);
}
