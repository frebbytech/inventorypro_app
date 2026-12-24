/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import db from "@/db/knex";
import { createActivityLog } from "@/lib/activity-log";
import { getAuthSession } from "@/lib/auth";
import { queueMessages } from "@/lib/outbox";
import { emitSyncEvent } from "@/lib/sync-bus";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import { InsertNotification, Result } from "@/types/globals";
import { generateId } from "@/utils/generator";

/**
 * Create a new notification scoped to the target user's tenant.
 */
export async function createNotification(
  notificationData: InsertNotification & { tenant_id?: string },
): Promise<Result<{ id: string }>> {
  try {
    const currentUser = await getAuthSession().catch(() => null);

    if (!notificationData.user_id) {
      return Result.fail("User ID is required to create a notification");
    }

    if (!notificationData.type || !notificationData.title) {
      return Result.fail("Notification type and title are required");
    }

    let tenantId: string | undefined =
      notificationData.tenant_id || currentUser?.tenant_id;
    if (!tenantId) {
      const targetUser = await db("users")
        .select("tenant_id")
        .where("id", notificationData.user_id)
        .first();
      tenantId = String(targetUser?.tenant_id || DEFAULT_TENANT_ID);
    }

    const newId = generateId();
    await db("notifications").insert({
      id: newId,
      tenant_id: tenantId,
      user_id: notificationData.user_id,
      type: notificationData.type,
      title: notificationData.title,
      message: notificationData.message || null,
      is_read: notificationData.is_read ?? false,
      reference_type: notificationData.reference_type || null,
      reference_id: notificationData.reference_id || null,
    });

    if (currentUser?.id) {
      await createActivityLog({
        activity_type: "notification_created",
        title: `Notification sent to user ${notificationData.user_id}`,
        description: notificationData.title,
        metadata: { notification_id: newId, type: notificationData.type },
      }).catch(() => {});
    }

    await emitSyncEvent({
      tenantId,
      entityType: "notification",
      entityId: newId,
      action: "upsert",
      payload: { user_id: notificationData.user_id },
      actorUserId: currentUser?.id || null,
    });

    await queueMessages([
      {
        tenantId,
        channel: "push",
        content: {
          items: [
            {
              userId: notificationData.user_id,
              title: notificationData.title,
              body: notificationData.message || notificationData.title,
              data: {
                notificationId: newId,
                type: notificationData.type,
                referenceType: notificationData.reference_type || null,
                referenceId: notificationData.reference_id || null,
              },
            },
          ],
        },
      },
    ]);

    return Result.ok({ id: newId });
  } catch (error: any) {
    console.error("Failed to create notification:", error);
    return Result.fail(error?.message || "Failed to create notification");
  }
}
