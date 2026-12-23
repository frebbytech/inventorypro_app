import "server-only";
import db from "@/db/knex";
import { getAuthSession } from "@/lib/auth";
import { decrypt } from "@/lib/encryption";
import { isPrivateOrLoopbackHost } from "@/lib/network-hosts";

export const DEFAULT_SMS_URL = "https://sms.arkesel.com/api/v2/sms/send";
export const DEFAULT_SMTP_HOST = "smtp.gmail.com";
export const DEFAULT_SMTP_PORT = 587;

const SMS_PROVIDER_ORIGIN = new URL(DEFAULT_SMS_URL).origin;
const SMTP_PORTS = [25, 465, 587, 2525];

/** The server calls this address with the store's API key, so it must be the provider's. */
export function assertSmsProviderUrl(url: string): void {
  if (!URL.canParse(url) || new URL(url).origin !== SMS_PROVIDER_ORIGIN) {
    throw new Error(`The SMS address must start with ${SMS_PROVIDER_ORIGIN}/`);
  }
}

/** Keeps the server from being used to reach its own network. */
export function assertPublicSmtpServer(host: string, port: number): void {
  const isDomainName = /^[a-z0-9.-]+\.[a-z0-9-]*[a-z][a-z0-9-]*$/i.test(host);
  if (!isDomainName || isPrivateOrLoopbackHost(host)) {
    throw new Error("Enter the public name of a mail server, such as smtp.gmail.com");
  }
  if (!SMTP_PORTS.includes(port)) {
    throw new Error(`The mail server port must be one of ${SMTP_PORTS.join(", ")}`);
  }
}

/**
 * Decrypted SMS and email credentials for a workspace. Never return these to a
 * browser. They live outside `src/actions`, where every export can be called remotely.
 */
export async function getDecryptedApiCredentials(tenantIdOverride?: string) {
  const tenantId = tenantIdOverride ?? (await getAuthSession())?.tenant_id;
  if (!tenantId) return null;

  const row = await db("api_settings")
    .leftJoin("users", "api_settings.user_id", "users.id")
    .where("api_settings.tenant_id", tenantId)
    .orderByRaw("CASE WHEN users.role = 'admin' THEN 0 ELSE 1 END")
    .first("api_settings.*");
  if (!row) return null;

  return {
    arkessel: {
      apiKey: row.arkessel_api_key ? decrypt(row.arkessel_api_key) : "",
      senderId: row.arkessel_sender_id || "",
      baseUrl: String(row.arkessel_base_url || DEFAULT_SMS_URL),
    },
    smtp: {
      host: String(row.smtp_host || DEFAULT_SMTP_HOST),
      port: Number(row.smtp_port) || DEFAULT_SMTP_PORT,
      secure: Boolean(row.smtp_secure),
      user: row.smtp_user || "",
      pass: row.smtp_password ? decrypt(row.smtp_password) : "",
      fromName: row.smtp_from_name || "",
      fromEmail: row.smtp_from_email || row.smtp_user || "",
    },
  };
}
