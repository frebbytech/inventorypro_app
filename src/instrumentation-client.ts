import { reportBrowserError } from "@/lib/report-error";

window.addEventListener("error", (event) => reportBrowserError(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => reportBrowserError(event.reason));
