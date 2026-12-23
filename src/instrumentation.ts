export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertProductionSettings } = await import("@/lib/startup-checks");
    assertProductionSettings();
  }
}
