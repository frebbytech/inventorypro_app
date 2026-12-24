import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendContactMessage } from "@/actions/contact";
import db from "@/db/knex";
import { sendEmail } from "@/lib/email";
import { runMaintenance } from "@/lib/maintenance";
import { emailOperators } from "@/lib/operators";
import { queueMessages, sendQueuedMessages, type OutgoingMessage } from "@/lib/outbox";
import { sendSms } from "@/lib/sms";
import { generateId } from "@/utils/generator";
import { openStore } from "./helpers/store";

vi.mock("@/lib/email", async (original) => ({
  ...(await original<object>()),
  sendEmail: vi.fn(),
}));
vi.mock("@/lib/sms", async (original) => ({ ...(await original<object>()), sendSms: vi.fn() }));
vi.mock("@/lib/operators", () => ({ emailOperators: vi.fn() }));

const email = (tenantId: string, extra = {}): OutgoingMessage => ({
  tenantId,
  channel: "email",
  content: { to: "ama@example.com", subject: "Receipt", text: "Thank you" },
  ...extra,
});
const rows = (tenantId: string) =>
  db("outgoing_messages").where("tenant_id", tenantId).orderBy("channel");
/** Pretend that the wait before the next attempt is over. */
const skipWait = () => db("outgoing_messages").where("status", "queued").update({ due_at_ms: 1 });

describe("message queue", () => {
  let tenantId = "";
  let adminId = "";

  beforeEach(async () => {
    const store = await openStore();
    ({ tenantId, adminId } = store);
    await db("outgoing_messages").del();
    await db("last_runs").del();
    vi.mocked(sendEmail).mockReset().mockResolvedValue({ success: true });
    vi.mocked(sendSms).mockReset().mockResolvedValue({ success: true });
    vi.mocked(emailOperators).mockReset().mockResolvedValue(true);
  });

  it("sends each message once and then forgets its text", async () => {
    await queueMessages([email(tenantId), email(tenantId), email(tenantId)]);
    await Promise.all([sendQueuedMessages(), sendQueuedMessages()]);
    expect(sendEmail).toHaveBeenCalledTimes(3);
    expect(await rows(tenantId)).toEqual(
      Array(3).fill(expect.objectContaining({ status: "sent", content: null, attempts: 1 })),
    );
  });

  it("waits and tries again, and gives up after six attempts", async () => {
    vi.mocked(sendEmail).mockRejectedValue(new Error("The mail server is down"));
    await queueMessages([email(tenantId)]);
    await sendQueuedMessages();
    const [first] = await rows(tenantId);
    expect(first).toMatchObject({ status: "queued", attempts: 1 });
    expect(first.due_at_ms).toBeGreaterThan(Date.now() + 50_000);
    await sendQueuedMessages();
    expect(sendEmail).toHaveBeenCalledTimes(1);

    for (let attempt = 2; attempt <= 6; attempt++) {
      await skipWait();
      await sendQueuedMessages();
    }
    expect(await rows(tenantId)).toMatchObject([
      { status: "failed", attempts: 6, last_error: "The mail server is down" },
    ]);
  });

  it("does not try again when that cannot help", async () => {
    vi.mocked(sendEmail).mockResolvedValue({ success: false, error: "No such address", isFinal: true });
    await queueMessages([email(tenantId)]);
    await sendQueuedMessages();
    expect(await rows(tenantId)).toMatchObject([{ status: "failed", attempts: 1 }]);
  });

  it("sends a message that a stopped server had taken", async () => {
    await queueMessages([email(tenantId)]);
    await db("outgoing_messages").update({ status: "sending", attempts: 1, due_at_ms: Date.now() - 1 });
    await sendQueuedMessages();
    expect(await rows(tenantId)).toMatchObject([{ status: "sent", attempts: 2 }]);
  });

  it("shows whether a broadcast reached everyone", async () => {
    const id = generateId();
    await db("broadcast_messages").insert({
      id,
      tenant_id: tenantId,
      sender_id: adminId,
      sender_name: "Ama",
      recipient_group: "all",
      channel: "email",
      content: "We are closed on Monday",
      recipient_count: 2,
      status: "queued",
    });
    const sms: OutgoingMessage = {
      tenantId,
      broadcastId: id,
      channel: "sms",
      content: { to: ["0240000000"], message: "Closed on Monday" },
    };
    vi.mocked(sendSms).mockResolvedValueOnce({ success: false, error: "Busy" });
    await queueMessages([email(tenantId, { broadcastId: id }), sms]);
    await sendQueuedMessages();
    const status = async () => (await db("broadcast_messages").where({ id }).first()).status;
    expect(await status()).toBe("queued");
    vi.mocked(sendSms).mockResolvedValueOnce({ success: false, isFinal: true });
    await skipWait();
    await sendQueuedMessages();
    expect(await status()).toBe("partial");
  });

  it("tells the store's admins once about messages that were given up", async () => {
    vi.mocked(sendEmail).mockResolvedValue({ success: false, isFinal: true });
    await queueMessages([email(tenantId)]);
    await runMaintenance();
    await db("last_runs").where("name", "maintenance").del();
    await runMaintenance();
    expect(
      await db("notifications").where({ user_id: adminId, reference_type: "messages" }),
    ).toHaveLength(1);
  });

  it("does not say that a contact message was sent when it cannot be", async () => {
    const message = {
      name: "Ama Mensah",
      email: "ama@example.com",
      subject: "A question",
      message: "Do you deliver to Kumasi?",
    };
    expect((await sendContactMessage(message)).success).toBe(true);
    expect(emailOperators).toHaveBeenCalledWith(
      expect.objectContaining({ replyTo: "ama@example.com", subject: "[Contact form] A question" }),
    );
    vi.mocked(emailOperators).mockResolvedValue(false);
    expect((await sendContactMessage(message)).success).toBe(false);
  });
});
