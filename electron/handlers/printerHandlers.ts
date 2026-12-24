import { BrowserWindow, ipcMain } from "electron";
import type { AssertOwnPage } from ".";
import { getPrinters } from "../printer";
import { printReceipt } from "../printReceipt";
import type { PrintOptions } from "../types/printer";

export function registerPrinterHandlers(assertOwnPage: AssertOwnPage): void {
  ipcMain.handle("printer:get-printers", async (event) => {
    assertOwnPage(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error("No window associated with this request");
    return getPrinters(win);
  });

  ipcMain.handle(
    "printer:print-receipt",
    async (event, html: string, printerName: string, options: PrintOptions) => {
      assertOwnPage(event);
      return printReceipt(html, printerName, options);
    },
  );
}
