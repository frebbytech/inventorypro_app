import "server-only";
import { after } from "next/server";
import db from "@/db/knex";
import { sendEmail } from "@/lib/email";
import {
  dispatchExpoPushNotifications,
  type MobilePushMessageItem,
} from "@/lib/pushNotifications";
import { sendSms } from "@/lib/sms";
import { emitSyncEvent } from "@/lib/sync-bus";
import { generateId } from "@/utils/generator";

/**
 * Emails, SMS and push notifications are saved first and sent after the answer, so a slow or
 * broken mail server never holds up a sale. What cannot be sent is tried again.
 *
 * A message can arrive twice in the rare case that the server stops right after sending it.
 */

interface EmailContent {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string;
}

interface SmsContent {
  to: string[];
  message: string;
  senderId?: string;
}

interface PushContent {
  items: MobilePushMessageItem[];
}

export type OutgoingMessage = { tenantId: string; broadcastId?: string } & (
  | { channel: "email"; content: EmailContent }
  | { channel: "sms"; content: SmsContent }
  | { channel: "push"; content: PushContent }
);

interface MessageRow {
  id: string;
  tenant_id: string;
  channel: OutgoingMessage["channel"];
  content: string;
  broadcast_id: string | null;
  attempts: number;
}

export interface SendResult {
  success: boolean;
  error?: string;
  /** Trying again cannot help, for example because the address does not exist. */
  isFinal?: boolean;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** The wait after each failed attempt. After the last one the message is given up. */
const RETRY_AFTER_MS = [1, 5, 15, 60, 240].map((minutes) => minutes * MINUTE_MS);
/** A sender that needs longer than this has stopped. */
const SENDING_MS = 5 * MINUTE_MS;
const AT_ONCE = 5;
const KEEP_DAYS = 30;

function countRecipients(message: OutgoingMessage): number {
  if (message.channel === "sms") return message.content.to.length;
  if (message.channel === "push") return message.content.items.length;
  return 1;
}

/** Save messages to be sent, and start sending as soon as the person has their answer. */
export async function queueMessages(messages: OutgoingMessage[]): Promise<void> {
  if (messages.length === 0) return;
  const now = Date.now();
  await db.batchInsert(
    "outgoing_messages",
    messages.map((message) => ({
      id: generateId(),
      tenant_id: message.tenantId,
      channel: message.channel,
      content: JSON.stringify(message.content),
      recipients: countRecipients(message),
      broadcast_id: message.broadcastId ?? null,
      due_at_ms: now,
      created_at_ms: now,
    })),
    100,
  );
  if (process.env.VITEST) return;
  const send = () =>
    sendQueuedMessages().catch((error) => console.error("[outbox] Could not send:", error));
  try {
    after(send);
  } catch {
    // Not in a request, so there is no answer to wait for.
    void send();
  }
}

async function claimNext(): Promise<MessageRow | null> {
  for (;;) {
    const now = Date.now();
    const next = await db("outgoing_messages")
      .whereIn("status", ["queued", "sending"])
      .where("due_at_ms", "<=", now)
      .orderBy("due_at_ms")
      .first("id", "due_at_ms");
    if (!next) return null;
    // Only one server gets it, because the update changes the time that it looks for.
    const claimed: MessageRow[] = await db("outgoing_messages")
      .where({ id: next.id, due_at_ms: next.due_at_ms })
      .whereIn("status", ["queued", "sending"])
      .update({
        status: "sending",
        due_at_ms: now + SENDING_MS,
        attempts: db.raw("attempts + 1"),
      })
      .returning(["id", "tenant_id", "channel", "content", "broadcast_id", "attempts"]);
    if (claimed.length > 0) return claimed[0];
  }
}

async function sendMessage(row: MessageRow): Promise<SendResult> {
  const tenantId = row.tenant_id;
  const content = JSON.parse(row.content);
  if (row.channel === "email") return sendEmail({ ...(content as EmailContent), tenantId });
  if (row.channel === "sms") return sendSms({ ...(content as SmsContent), tenantId });
  const { failed, sent } = await dispatchExpoPushNotifications({
    tenantId,
    items: (content as PushContent).items,
  });
  // Once some phones have it, sending it again would show it twice there.
  return failed > 0 && sent === 0
    ? { success: false, error: "The push service did not answer." }
    : { success: true };
}

async function sendAndRecord(row: MessageRow): Promise<boolean> {
  const result = await sendMessage(row).catch(
    (error): SendResult => ({ success: false, error: String(error?.message ?? error) }),
  );
  const wait = RETRY_AFTER_MS[row.attempts - 1];
  const outcome = result.success
    ? { status: "sent", content: null, last_error: null, done_at_ms: Date.now() }
    : result.isFinal || wait === undefined
      ? { status: "failed", done_at_ms: Date.now() }
      : { status: "queued", due_at_ms: Date.now() + wait };
  await db("outgoing_messages")
    .where({ id: row.id, attempts: row.attempts })
    .update({ last_error: result.error?.slice(0, 300) ?? null, ...outcome });
  if (outcome.status === "failed") {
    console.error("[outbox] Gave up on a message.", {
      id: row.id,
      tenantId: row.tenant_id,
      channel: row.channel,
      attempts: row.attempts,
    });
  }
  if (row.broadcast_id && outcome.status !== "queued") {
    await updateBroadcast(row.tenant_id, row.broadcast_id);
  }
  return result.success;
}

/** A broadcast is done when all of its messages are. */
async function updateBroadcast(tenantId: string, broadcastId: string): Promise<void> {
  const rows: { status: string; count: number }[] = await db("outgoing_messages")
    .where("broadcast_id", broadcastId)
    .groupBy("status")
    .select("status")
    .count({ count: "*" });
  const has = (status: string) => rows.some((row) => row.status === status);
  if (has("queued") || has("sending")) return;
  const status = !has("failed") ? "sent" : has("sent") ? "partial" : "failed";
  await db("broadcast_messages")
    .where({ id: broadcastId, tenant_id: tenantId })
    .update({ status });
  await emitSyncEvent({
    tenantId,
    entityType: "message",
    entityId: broadcastId,
    action: "upsert",
    payload: { status },
  });
}

/** Send what is due, a few at a time, and stop taking new ones when the time is up. */
export async function sendQueuedMessages(
  maxMs = 45_000,
): Promise<{ sent: number; notSent: number }> {
  const stopAt = Date.now() + maxMs;
  const totals = { sent: 0, notSent: 0 };
  const work = async () => {
    while (Date.now() < stopAt) {
      const row = await claimNext();
      if (!row) return;
      if (await sendAndRecord(row)) totals.sent += 1;
      else totals.notSent += 1;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return totals;
}

export async function deleteOldMessages(): Promise<void> {
  await db("outgoing_messages")
    .whereIn("status", ["sent", "failed"])
    .where("done_at_ms", "<", Date.now() - KEEP_DAYS * DAY_MS)
    .del();
}
