// main/printReceipt.ts
import { BrowserWindow } from "electron";
import { PrintOptions } from "./types/printer";
import { log } from "./log";

export async function printReceipt(
  html: string,
  printerName: string,
  options: PrintOptions,
): Promise<void> {
  // Create an offscreen window to optimize performance and prevent visual flickering
  const printWin = new BrowserWindow({
    show: false,
    // A receipt is plain text and pictures. It has product names in it, so it runs no scripts.
    webPreferences: { offscreen: true, javascript: false },
  });

  try {
    // log(`Print started for printer: ${printerName}`);
    // log(`Width: ${options.width}, Height: ${options.height}`);

    // Wait for the HTML content to completely finish loading before attempting to print
    await printWin.loadURL(
      "data:text/html;charset=UTF-8," + encodeURIComponent(html),
    );

    await new Promise<void>((resolve, reject) => {
      printWin.webContents.print(
        {
          silent: true,
          deviceName: printerName,
          printBackground: true,
          usePrinterDefaultPageSize: true,
          margins: {
            marginType: "none",
          },
          // footer:"By Frebbytech Solutions (+233 543 772 591)"

          // 2. Remove manual margins so the driver determines printable areas
          // pageSize: {
          //   width: options.width,
          //  height: options.height > 150000 ? 100000 : options.height,
          // },
        },
        (success: boolean, failureReason: string) => {
          // log(`Print callback triggered for printer: ${printerName}, success: ${success}, failureReason: ${failureReason}`);
          if (!success) {
            log(
              `Failed to print receipt for printer: ${printerName}, reason: ${failureReason}`,
            );
            reject(new Error(failureReason || "Unknown printing error"));
            return;
          }
          resolve();
        },
      );
    });
  } catch (error: any) {
    log(`Error printing receipt: ${error.message}`);
    throw error; // Re-throw so the calling UI knows the print failed
  } finally {
    // Add a short timeout to let the OS spooler finish handling the print stream before destroying the window
    setTimeout(() => {
      if (!printWin.isDestroyed()) {
        printWin.destroy();
        // log("Print window successfully destroyed.");
      }
    }, 2000);
  }
}
