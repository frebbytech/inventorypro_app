/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";

import db from "@/db/knex";
import { Settings, UpdateSettingsInput, Result } from "@/types/globals";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "./_actions";
import { buildDefaultSettingsRow } from "@/lib/auth";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import { emitSyncEvent } from "@/lib/sync-bus";
import { settingsUpdateSchema } from "@/lib/settings-schema";
import { createAuditLog } from "@/lib/audit";
import { parseMemberSaleAlertChannels } from "@/lib/mobile-api";

export async function getSettings(): Promise<Result<Settings>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id) {
      return Result.fail("Unauthorized");
    }

    const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

    let settings = await db("settings")
      .where("tenant_id", tenantId)
      .orderByRaw("CASE WHEN user_id = ? THEN 0 ELSE 1 END", [currentUser.id])
      .first();

    if (!settings) {
      const defaults = buildDefaultSettingsRow({
        userId: currentUser.id,
        tenantId,
        businessName: currentUser.tenant_name || "Inventory Pro",
        businessEmail: currentUser.email || "",
        businessPhone: currentUser.phonenumber || "",
      });

      await db("settings").insert(defaults);
      settings = await db("settings").where("id", defaults.id).first();
    }

    return Result.ok(settings);
  } catch (error: any) {
    console.error("Failed to fetch settings:", error);
    return Result.fail(error?.message || "Failed to fetch settings");
  }
}

/**
 * Update settings strictly for the current user's workspace (tenant).
 */
export async function updateSettings(
  input: UpdateSettingsInput,
): Promise<Result<Settings>> {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser?.id || !currentUser?.tenant_id) {
      return Result.fail("Unauthorized");
    }

    const tenantId = currentUser.tenant_id;
    const parsed = settingsUpdateSchema.safeParse(input);
    if (!parsed.success) {
      return Result.fail(parsed.error.issues[0]?.message || "Check the settings.");
    }
    const payload: Record<string, any> = { ...parsed.data };

    const isThemeOnlyUpdate =
      Object.keys(payload).length > 0 &&
      Object.keys(payload).every((k) => k === "theme" || k === "accent_color");
    if (!isThemeOnlyUpdate && currentUser.role !== "admin") {
      return Result.fail("Admin permission is required to update store settings.");
    }

    if (
      payload.member_sale_alert_enabled !== undefined ||
      payload.member_sale_alert_channels !== undefined
    ) {
      const normalizedChannels =
        payload.member_sale_alert_channels !== undefined
          ? parseMemberSaleAlertChannels(payload.member_sale_alert_channels, [])
          : undefined;
      if (
        payload.member_sale_alert_enabled &&
        normalizedChannels !== undefined &&
        normalizedChannels.length === 0
      ) {
        return Result.fail(
          "Select at least one alert channel (In-app, Email, or SMS).",
        );
      }
      if (normalizedChannels !== undefined) {
        payload.member_sale_alert_channels = JSON.stringify(
          normalizedChannels.length > 0 ? normalizedChannels : ["in_app"],
        );
      }
      if (payload.member_sale_alert_enabled !== undefined) {
        payload.member_sale_alert_enabled = Boolean(
          payload.member_sale_alert_enabled,
        );
      }
    }

    let existing = await db("settings").where("tenant_id", tenantId).first();
    if (!existing) {
      const defaults = buildDefaultSettingsRow({
        userId: currentUser.id,
        tenantId,
        businessName: payload.business_name || currentUser.tenant_name || "Inventory Pro",
      });
      await db("settings").insert(defaults);
      existing = defaults;
    }

    await db("settings")
      .where("tenant_id", tenantId)
      .update({
        ...payload,
        updated_at: new Date().toISOString(),
      });

    if (!isThemeOnlyUpdate) {
      const changed = Object.keys(payload).filter(
        (key) => key !== "logo" && String(existing[key] ?? "") !== String(payload[key] ?? ""),
      );
      if (changed.length > 0) {
        await createAuditLog({
          entity_type: "settings",
          entity_id: String(existing.id),
          action: "update",
          old_values: Object.fromEntries(changed.map((key) => [key, existing[key]])),
          new_values: Object.fromEntries(changed.map((key) => [key, payload[key]])),
        });
      }
    }

    if (payload.business_name && String(payload.business_name).trim()) {
      await db("tenants")
        .where("id", tenantId)
        .update({
          name: String(payload.business_name).trim(),
          updated_at: new Date().toISOString(),
        })
        .catch(() => {});
    }

    const updatedSetting = await db("settings")
      .where("tenant_id", tenantId)
      .first();

    revalidatePath("/admin/settings");
    await emitSyncEvent({
      tenantId,
      entityType: "settings",
      entityId: updatedSetting?.id || existing.id,
      action: "upsert",
      actorUserId: currentUser.id,
    });

    return Result.ok(updatedSetting);
  } catch (error: any) {
    console.error("Failed to update settings:", error?.message || error);
    return Result.fail(error?.message || "Failed to update settings");
  }
}
