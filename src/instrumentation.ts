import type { Instrumentation } from "next";

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { assertProductionSettings } = await import("@/lib/startup-checks");
  assertProductionSettings();
  const { prepareDatabase } = await import("@/lib/database-setup");
  await prepareDatabase();
}

/** Next.js calls this for every error on a page or in a request that nothing else handled. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // The visitor left before the page was complete.
  if (/destination stream|aborted/i.test(String((error as Error)?.message))) return;
  const { recordError } = await import("@/lib/error-reports");
  await recordError({
    source: "server",
    place: `${request.method} ${context.routePath || request.path}`,
    error,
  });
};
