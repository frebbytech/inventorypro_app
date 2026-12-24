import "server-only";
import { claimRun } from "@/lib/last-runs";
import { alertStoreAdmins } from "@/lib/security-alerts";

const STUCK_AFTER_MINUTES = 2 * 60;
const ALERT_EVERY_MS = 12 * 60 * 60 * 1000;

/**
 * Phones say how many changes they have not uploaded yet, and for how long the oldest one waits.
 * A phone that is online and still has old ones needs someone to look at it. Never throws.
 */
export async function checkStuckUploads(input: {
  tenantId: string;
  user: { id: string; username: string };
  waiting: number;
  waitingMinutes: number;
}): Promise<void> {
  const { tenantId, user, waiting, waitingMinutes } = input;
  if (!(waiting > 0 && waitingMinutes >= STUCK_AFTER_MINUTES)) return;
  try {
    if (!(await claimRun(`stuck-uploads:${user.id}`, ALERT_EVERY_MS))) return;
    const hours = Math.floor(waitingMinutes / 60);
    await alertStoreAdmins({
      tenantId,
      title: "Sales or changes are stuck on a phone",
      message: `The phone of ${user.username} has ${waiting} ${waiting === 1 ? "change" : "changes"} that did not reach the store for ${hours} hours. Open Sync Queue & Conflicts on that phone. If another person made them, that person must sign in there.`,
      subjectId: user.id,
      about: "stuck_uploads",
    });
  } catch (error) {
    console.error("[alerts] Could not check for stuck uploads:", error);
  }
}
