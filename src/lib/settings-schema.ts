import { z } from "zod";

const text = (max: number) => z.string().max(max);
const clock = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "Enter a time such as 08:00.");
const switchValue = z.union([z.boolean(), z.literal(0), z.literal(1)]);

/**
 * The only settings a request may change. Anything else it sends, such as another
 * store's ID, is dropped.
 */
export const settingsUpdateSchema = z
  .object({
    logo: text(2_000_000).nullable(),
    business_name: text(255).nullable(),
    business_address: text(1000).nullable(),
    business_phone: text(50).nullable(),
    business_email: text(255).nullable(),
    currency: text(10),
    tax_rate: z.coerce
      .number()
      .min(0, "The tax rate cannot be below 0%.")
      .max(100, "The tax rate cannot be above 100%."),
    language: text(10),
    business_opening_time: clock,
    business_closing_time: clock,
    business_hours_schedule: z.union([text(10_000), z.array(z.unknown())]),
    business_hours_notes: text(2000).nullable(),
    business_24_7: switchValue,
    eod_report_enabled: switchValue,
    eod_business_closing_time: clock,
    eod_channels: z.union([text(200), z.array(text(20))]),
    eod_admin_email: text(255).nullable(),
    eod_admin_phone: text(50).nullable(),
    theme: text(20),
    accent_color: text(20),
    notification_email: switchValue,
    notification_push: switchValue,
    notification_sms: switchValue,
    member_sale_alert_enabled: switchValue,
    member_sale_alert_channels: z.union([text(200), z.array(text(20))]),
    stock_audio_alert: switchValue,
    stock_audio_volume: z.coerce.number().min(0).max(1),
    stock_audio_tone: text(50),
    stock_alert_threshold: z.coerce.number().int().min(0).max(1_000_000),
    printer_device_name: text(255).nullable(),
    print_after_sale: switchValue,
    paper_size: text(20),
    members_can_refund: switchValue,
    members_can_adjust_stock: switchValue,
    member_discount_limit_percent: z.coerce
      .number()
      .int("Enter the discount limit as a whole number.")
      .min(0, "The discount limit cannot be below 0%.")
      .max(100, "The discount limit cannot be above 100%."),
  })
  .partial();
