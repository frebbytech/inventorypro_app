import "server-only";
import db from "@/db/knex";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";

export interface EODUser {
  id: string;
  tenant_id: string;
  eod_report_enabled: boolean;
  eod_business_closing_time: string;
  eod_channels: string | null;
  eod_admin_email: string | null;
  eod_admin_phone: string | null;
}

/**
 * Get one primary admin per tenant that has EOD sales reports enabled.
 */
export async function getUsersWithEODEnabled(): Promise<EODUser[]> {
  const rows = await db("users as u")
    .innerJoin("settings as s", "s.tenant_id", "u.tenant_id")
    .select(
      "u.id",
      "u.tenant_id",
      "u.role",
      "s.eod_report_enabled",
      "s.eod_business_closing_time",
      "s.eod_channels",
      "s.eod_admin_email",
      "s.eod_admin_phone",
    )
    .where({ "s.eod_report_enabled": 1, "u.role": "admin" })
    .orderBy("u.created_at", "asc");

  const seenTenants = new Set<string>();
  const deduped: EODUser[] = [];

  for (const row of rows) {
    const tenantId = String(row.tenant_id || DEFAULT_TENANT_ID);
    if (seenTenants.has(tenantId)) continue;
    seenTenants.add(tenantId);

    deduped.push({
      id: row.id,
      tenant_id: tenantId,
      eod_report_enabled: Boolean(row.eod_report_enabled),
      eod_business_closing_time: row.eod_business_closing_time || "18:00",
      eod_channels: row.eod_channels ?? null,
      eod_admin_email: row.eod_admin_email ?? null,
      eod_admin_phone: row.eod_admin_phone ?? null,
    });
  }

  return deduped;
}
