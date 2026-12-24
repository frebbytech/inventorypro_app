import "server-only";
import { createHash } from "node:crypto";
import nodemailer, { Transporter } from "nodemailer";
import {
  assertPublicSmtpServer,
  getDecryptedApiCredentials,
} from "@/lib/api-credentials";

// ── Types ──
export interface EmailAttachment {
  filename: string;
  content: Buffer | string;
  contentType?: string;
}

export interface EmailPayload {
  to: string | string[];
  subject: string;
  /** Plain text body (required unless html is provided) */
  text?: string;
  /** Optional HTML body */
  html?: string;
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string;
  attachments?: EmailAttachment[];
  /** Overrides the "From" name/email from settings */
  fromName?: string;
  fromEmail?: string;
  /** Optional tenant override for server/mobile background sends */
  tenantId?: string;
}

export interface EmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
  /** Sending it again cannot help. */
  isFinal?: boolean;
  raw?: any;
}

// ── Connections (per server instance) ──
const MAX_CONNECTIONS = 20;
const connections = new Map<string, { settings: string; transporter: Transporter }>();

async function getTransporter(tenantId?: string): Promise<Transporter> {
  const creds = await getDecryptedApiCredentials(tenantId);
  if (!creds?.smtp?.user || !creds?.smtp?.pass) {
    throw new Error("SMTP credentials not configured");
  }

  const { host, port, secure, user, pass } = creds.smtp;
  assertPublicSmtpServer(host, port);

  // With the password, so that a new password is used at once and the old one no longer.
  const settings = createHash("sha256")
    .update(JSON.stringify([host, port, secure, user, pass]))
    .digest("hex");
  const key = tenantId || user;
  const existing = connections.get(key);
  if (existing?.settings === settings) return existing.transporter;
  existing?.transporter.close();
  connections.delete(key);

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    // Sensible defaults for Gmail
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  connections.set(key, { settings, transporter });
  const [oldestKey, oldest] = connections.entries().next().value!;
  if (connections.size > MAX_CONNECTIONS) {
    oldest.transporter.close();
    connections.delete(oldestKey);
  }
  return transporter;
}

// ── Core sender ──
export async function sendEmail(payload: EmailPayload): Promise<EmailResult> {
  try {
    const creds = await getDecryptedApiCredentials(payload.tenantId);
    if (!creds?.smtp?.user || !creds?.smtp?.pass) {
      return { success: false, isFinal: true, error: "SMTP credentials not configured" };
    }

    if (!payload.text && !payload.html) {
      return { success: false, error: "Email must include text or html body" };
    }

    const transporter = await getTransporter(payload.tenantId);

    const fromName = payload.fromName || creds.smtp.fromName || "";
    const fromEmail =
      payload.fromEmail || creds.smtp.fromEmail || creds.smtp.user;
    const from = fromName ? { name: fromName, address: fromEmail } : fromEmail;

    const info = await transporter.sendMail({
      from,
      to: payload.to,
      cc: payload.cc,
      bcc: payload.bcc,
      replyTo: payload.replyTo,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      attachments: payload.attachments,
    });

    return { success: true, messageId: info.messageId, raw: info };
  } catch (error: any) {
    console.error("sendEmail error:", error);
    // 5xx for the address itself: the mailbox does not exist or refuses the mail.
    const isFinal = error?.code === "EENVELOPE" && Number(error?.responseCode) >= 500;
    return { success: false, isFinal, error: error?.message || "Failed to send email" };
  }
}

/**
 * Verify the SMTP connection (already used by the API Settings page).
 */
export async function verifySmtpConnection(): Promise<EmailResult> {
  try {
    const transporter = await getTransporter();
    await transporter.verify();
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error?.message || "SMTP verify failed" };
  }
}

/** Names typed by users must not add links or pictures to an email. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── HTML email wrapper (nice, consistent branding) ──
/** `bodyHtml` is used as it is: escape the values in it with `escapeHtml`. */
export function buildEmailHtml(opts: {
  businessName: string;
  logoUrl?: string | null;
  title: string;
  bodyHtml: string;
  footerNote?: string;
}): string {
  const { bodyHtml } = opts;
  const businessName = escapeHtml(opts.businessName);
  const logoUrl = escapeHtml(opts.logoUrl);
  const title = escapeHtml(opts.title);
  const footerNote = escapeHtml(opts.footerNote);
  return `
  <!DOCTYPE html>
  <html>
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5; margin: 0; padding: 20px; }
        .container { max-width: 600px; margin: 0 auto; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 10px rgba(0,0,0,0.05); }
        .header { padding: 24px; text-align: center; border-bottom: 1px solid #eee; }
        .header img { max-height: 60px; }
        .header h1 { margin: 0; font-size: 18px; color: #111; }
        .content { padding: 24px; color: #333; line-height: 1.6; font-size: 14px; }
        .footer { padding: 16px; text-align: center; font-size: 12px; color: #888; border-top: 1px solid #eee; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          ${logoUrl ? `<img src="${logoUrl}" alt="${businessName}" />` : ""}
          <h1>${businessName}</h1>
        </div>
        <div class="content">
          <h2 style="margin-top:0;">${title}</h2>
          ${bodyHtml}
        </div>
        <div class="footer">
          ${footerNote || `© ${new Date().getFullYear()} ${businessName}. All rights reserved.`}
        </div>
      </div>
    </body>
  </html>`;
}

// ── Prebuilt email templates ──

export function saleReceiptEmailHtml(opts: {
  businessName: string;
  logoUrl?: string | null;
  customerName: string;
  saleId: string;
  saleDate: string;
  items: { name: string; quantity: number; unitPrice: string; subtotal: string }[];
  totalAmount: string;
}): string {
  const rows = opts.items
    .map(
      (i) => `
      <tr>
        <td style="padding:6px 0;">${escapeHtml(i.name)}</td>
        <td style="text-align:right;">${escapeHtml(i.quantity)}</td>
        <td style="text-align:right;">${escapeHtml(i.unitPrice)}</td>
        <td style="text-align:right;">${escapeHtml(i.subtotal)}</td>
      </tr>`
    )
    .join("");

  const bodyHtml = `
    <p>Hi ${escapeHtml(opts.customerName)},</p>
    <p>Thank you for your purchase! Here's a summary of your receipt <strong>#${escapeHtml(opts.saleId)}</strong> on ${escapeHtml(opts.saleDate)}.</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
      <thead>
        <tr style="border-bottom:1px solid #eee;">
          <th align="left" style="padding-bottom:6px;">Item</th>
          <th align="right">Qty</th>
          <th align="right">Price</th>
          <th align="right">Total</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr>
          <td colspan="3" style="text-align:right;padding-top:12px;font-weight:bold;">Grand Total:</td>
          <td style="text-align:right;padding-top:12px;font-weight:bold;">${escapeHtml(opts.totalAmount)}</td>
        </tr>
      </tfoot>
    </table>
    <p style="margin-top:20px;">We appreciate your business!</p>
  `;

  return buildEmailHtml({
    businessName: opts.businessName,
    logoUrl: opts.logoUrl,
    title: "Your Receipt",
    bodyHtml,
  });
}

export function verifyEmailHtml(opts: {
  businessName: string;
  logoUrl?: string | null;
  code: string;
}): string {
  return buildEmailHtml({
    businessName: opts.businessName,
    logoUrl: opts.logoUrl,
    title: "Verify your email",
    bodyHtml: `
      <p>Use the following code to verify your email address:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:4px;text-align:center;margin:24px 0;">${escapeHtml(opts.code)}</p>
      <p>If you didn't request this, you can safely ignore this email.</p>
    `,
  });
}