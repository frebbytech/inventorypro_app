import "server-only";
import { claimRun } from "@/lib/last-runs";
import { getErrorStatus } from "@/lib/mobile-error";
import { alertStoreAdmins } from "@/lib/security-alerts";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Tell the store's admins that the app failed to save a sale, at most once an hour. A sale that
 * was refused for a good reason, such as too little stock, is not a failure. Never throws.
 */
export async function alertAboutFailedSale(tenantId: string, error: unknown): Promise<void> {
  if (getErrorStatus(error).status < 500) return;
  try {
    if (!(await claimRun(`failed-sale:${tenantId}`, HOUR_MS))) return;
  } catch {
    // The database may be what is failing.
    return;
  }
  await alertStoreAdmins({
    tenantId,
    title: "A sale could not be saved",
    message:
      "Something went wrong while a sale was being saved. Ask your cashiers to check that their last sales are in the sales list. Phones keep the sale and send it again.",
    subjectId: tenantId,
    about: "failed_sale",
  });
}
