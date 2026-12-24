import "server-only";
import db from "@/db/knex";
import { deleteOldErrors } from "@/lib/error-reports";
import { claimRun } from "@/lib/last-runs";
import { emailOperators } from "@/lib/operators";
import { deleteOldMessages, sendQueuedMessages } from "@/lib/outbox";
import { alertStoreAdmins } from "@/lib/security-alerts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RUN_EVERY_MS = 5 * MINUTE_MS;

/** Tell the admins of a store that customers or staff did not get their messages. */
async function alertAboutUnsentMessages(): Promise<void> {
  const failed: { tenant_id: string; total: number }[] = await db("outgoing_messages")
    .where("status", "failed")
    .where("done_at_ms", ">", Date.now() - 6 * HOUR_MS)
    .whereNot("channel", "push")
    .groupBy("tenant_id")
    .select("tenant_id")
    .sum({ total: "recipients" });
  for (const { tenant_id: tenantId, total } of failed) {
    if (!(await claimRun(`unsent-messages:${tenantId}`, 6 * HOUR_MS))) continue;
    await alertStoreAdmins({
      tenantId,
      title: "Messages could not be sent",
      message: `${total} email or SMS ${Number(total) === 1 ? "message was" : "messages were"} not sent. Check the email and SMS settings of your store.`,
      subjectId: tenantId,
      about: "messages",
    });
  }
}

/** Email the Super Admins about errors that were never seen before. */
async function alertAboutNewErrors(): Promise<void> {
  const last = await db("last_runs").where("name", "new-errors").first("ran_at_ms");
  const since = Number(last?.ran_at_ms ?? 0);
  const errors = await db("error_reports")
    .where("first_seen_ms", ">", since)
    .orderBy("times", "desc")
    .limit(20)
    .select("source", "place", "message", "times");
  if (errors.length === 0 || !(await claimRun("new-errors", HOUR_MS))) return;
  const isSent = await emailOperators({
    subject: `Inventory Pro: ${errors.length} new ${errors.length === 1 ? "error" : "errors"}`,
    text: [
      "These errors happened for the first time. The Production Ops page of the Super Admin has the details.",
      ...errors.map(
        ({ source, place, message, times }) => `${message}\n  ${source}, ${place}, ${times} times`,
      ),
    ].join("\n\n"),
  });
  if (!isSent) {
    console.warn("[errors] New errors, but no mail account to tell the Super Admins.", {
      count: errors.length,
    });
  }
}

/**
 * Send waiting messages, tell people about problems and delete old records. It runs while anyone
 * has the app open, and from the scheduled job. Only one server does it at a time.
 */
export async function runMaintenance(): Promise<void> {
  if (!(await claimRun("maintenance", RUN_EVERY_MS))) return;
  for (const job of [
    () => sendQueuedMessages(15_000),
    alertAboutUnsentMessages,
    alertAboutNewErrors,
    deleteOldMessages,
    deleteOldErrors,
  ]) {
    await job().catch((error) => console.error("[maintenance] A job failed:", error));
  }
}
