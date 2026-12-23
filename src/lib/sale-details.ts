/* eslint-disable @typescript-eslint/no-explicit-any */
export function parseSaleDetails(raw: unknown): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === "object") return raw as Record<string, any>;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") return parsed;
      return { notes: String(parsed) };
    } catch {
      return { notes: trimmed };
    }
  }
  return {};
}
