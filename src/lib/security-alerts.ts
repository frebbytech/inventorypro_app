import "server-only";
import db from "@/db/knex";
import { createNotification } from "@/lib/notifications";

/** Tell a store's admins about something they may need to act on. Never throws. */
export async function alertStoreAdmins(input: {
  tenantId: string;
  title: string;
  message: string;
  subjectId: string;
  about?: "security" | "messages" | "sync_conflict" | "failed_sale" | "stuck_uploads";
}): Promise<void> {
  const about = input.about ?? "security";
  console.warn(`[${about}] ${input.title}`, {
    tenantId: input.tenantId,
    subjectId: input.subjectId,
  });
  try {
    const admins = await db("users")
      .where({ tenant_id: input.tenantId, role: "admin" })
      .select("id");
    for (const admin of admins) {
      await createNotification({
        tenant_id: input.tenantId,
        user_id: String(admin.id),
        type: "system",
        title: input.title,
        message: input.message,
        reference_type: about,
        reference_id: input.subjectId,
      });
    }
  } catch (error) {
    console.error("[alerts] Could not alert the store's admins:", error);
  }
}

export function alertNewAdmin(input: {
  tenantId: string;
  userId: string;
  username: string;
  addedBy: string;
}): Promise<void> {
  return alertStoreAdmins({
    tenantId: input.tenantId,
    title: "New admin in your store",
    message: `${input.addedBy} gave ${input.username} admin access. If you did not expect this, change the role under Employees.`,
    subjectId: input.userId,
  });
}
