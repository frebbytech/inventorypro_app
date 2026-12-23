export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { assertProductionSettings } = await import("@/lib/startup-checks");
  assertProductionSettings();
  const { prepareDatabase } = await import("@/lib/database-setup");
  await prepareDatabase();
}
