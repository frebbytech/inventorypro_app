/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import { revalidatePath } from "next/cache";
import db from "@/db/knex";
import { getRequestOrigin } from "@/lib/audit";
import { getAuthSession } from "@/lib/auth";
import { DEFAULT_TENANT_ID } from "@/lib/tenant";
import { generateId } from "@/utils/generator";

/**
 * Create a new activity log entry.
 */
export async function createActivityLog(data: {
  activity_type: string;
  title: string;
  description?: string;
  metadata?: Record<string, any>;
}) {
  const currentUser = await getAuthSession();
  if (!currentUser?.id) throw new Error("Unauthorized");
  const tenantId = currentUser.tenant_id || DEFAULT_TENANT_ID;

  if (!data.activity_type || !data.title) {
    throw new Error("activity_type and title are required");
  }

  const { ipAddress, userAgent } = await getRequestOrigin();
  const enrichedMetadata = {
    ...(data.metadata || {}),
    ...(ipAddress ? { ip_address: ipAddress } : {}),
    ...(userAgent ? { user_agent: userAgent } : {}),
  };

  try {
    const result = await db("activity_logs").insert({
      id: generateId(),
      tenant_id: tenantId,
      user_id: currentUser.id,
      activity_type: data.activity_type,
      title: data.title,
      description: data.description || null,
      metadata: Object.keys(enrichedMetadata).length
        ? JSON.stringify(enrichedMetadata)
        : null,
      created_at: db.fn.now(),
    });

    try {
      revalidatePath("/activity-logs");
    } catch {
      // Ignore outside Next.js render context
    }
    return result;
  } catch (error) {
    console.error("Failed to create activity log:", error);
    throw new Error("Database error while creating activity log");
  }
}
