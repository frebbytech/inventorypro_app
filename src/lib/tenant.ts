export const DEFAULT_TENANT_ID = "default-tenant";
export const DEFAULT_TENANT_NAME = "Inventory Pro";
export const DEFAULT_TENANT_SLUG = "inventory-pro";

export function normalizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `store-${Date.now().toString(36)}`;
}

export function normalizeTenantAccessMode(
  raw: unknown,
): "both" | "mobile_only" | "web_only" {
  if (raw === "mobile_only" || raw === "web_only" || raw === "both") {
    return raw;
  }
  return "both";
}
