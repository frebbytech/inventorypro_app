import "server-only";
import { headers } from "next/headers";

/**
 * The address a request came from, as set by the hosting provider. Null for a request
 * without one, such as on the desktop app or in a scheduled job.
 */
export async function getClientAddress(): Promise<string | null> {
  try {
    const list = await headers();
    const address = list.get("x-real-ip") || list.get("x-forwarded-for")?.split(",")[0];
    return address?.trim().slice(0, 64) || null;
  } catch {
    return null;
  }
}
