import "server-only";
import db from "@/db/knex";
import { getDecryptedApiCredentials } from "@/lib/api-credentials";
import { queueMessages } from "@/lib/outbox";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";

/**
 * Email the Super Admins, who run Inventory Pro for all stores, from the mail account of the
 * first store. False when there is no account to send it with.
 */
export async function emailOperators(message: {
  subject: string;
  text: string;
  replyTo?: string;
}): Promise<boolean> {
  const [credentials, operators] = await Promise.all([
    getDecryptedApiCredentials(DEFAULT_TENANT_ID),
    db("super_admins").select("email"),
  ]);
  if (!credentials?.smtp.user || !credentials.smtp.pass || operators.length === 0) return false;
  await queueMessages(
    operators.map(({ email }) => ({
      tenantId: DEFAULT_TENANT_ID,
      channel: "email",
      content: { to: email, ...message },
    })),
  );
  return true;
}
