import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 5 * 1024 * 1024;

export function getLogPath(): string {
  return path.join(app.getPath("userData"), "app.log");
}

/** Keep one old log, so that the logs of a till that is on for months stay small. */
export function trimLog(): void {
  const file = getLogPath();
  if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) {
    fs.renameSync(file, `${file}.old`);
  }
}

export function log(message: string): void {
  fs.appendFileSync(getLogPath(), `${new Date().toISOString()} ${message.trimEnd()}\n`);
}
