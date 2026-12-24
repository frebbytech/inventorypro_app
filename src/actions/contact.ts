"use server";

import { z } from "zod";
import { getClientAddress } from "@/lib/client-address";
import { emailOperators } from "@/lib/operators";
import { registerAttempt } from "@/lib/rate-limit";
import { Result } from "@/types/globals";

const contactSchema = z.object({
  name: z.string().trim().min(2, "Name is required").max(100),
  email: z.string().trim().email("Invalid email address").max(200),
  phone: z.string().trim().max(40).optional(),
  subject: z.string().trim().min(3, "Subject is required").max(150),
  message: z.string().trim().min(10, "Message must be at least 10 characters").max(5000),
});

const MESSAGES_PER_VISITOR = 3;
const MESSAGES_IN_ALL = 30;

/** Email a message from the public contact page to the people who run Inventory Pro. */
export async function sendContactMessage(
  data: z.input<typeof contactSchema>,
): Promise<Result<{ success: true }>> {
  try {
    const parsed = contactSchema.safeParse(data);
    if (!parsed.success) return Result.fail(parsed.error.issues[0].message);
    const { name, email, phone, subject, message } = parsed.data;

    const address = await getClientAddress();
    const limits = [registerAttempt("contact_form", "everyone", MESSAGES_IN_ALL)];
    if (address) limits.push(registerAttempt("contact_form", address, MESSAGES_PER_VISITOR));
    if ((await Promise.all(limits)).some((limit) => !limit.allowed)) {
      return Result.fail("Too many messages. Please try again in 15 minutes.");
    }

    const isSent = await emailOperators({
      replyTo: email,
      subject: `[Contact form] ${subject}`,
      text: `From: ${name}\nEmail: ${email}\nPhone: ${phone || "not given"}\n\n${message}`,
    });
    if (!isSent) {
      console.error("[contact] No mail account or no Super Admin to send a message to.");
      return Result.fail("Messages cannot be sent right now. Please call or email us instead.");
    }
    return Result.ok({ success: true });
  } catch (error) {
    console.error("[contact] Could not take a message:", error);
    return Result.fail("Your message could not be sent. Please try again.");
  }
}
