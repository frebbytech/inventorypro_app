import Constants from "expo-constants";
import { resolveApiBaseUrl } from "@/api/httpAdapter";

const MAX_PER_START = 5;
const reported = new Set<string>();

/**
 * Tell the server about a crash. It gets the screen's name, the error and the app version. It
 * does not get who is signed in, and it removes personal data from the text before saving it.
 */
export function reportCrash(error: unknown, screen: string): void {
  if (__DEV__) return;
  const { name, message, stack } = (error ?? {}) as Partial<Error>;
  const text = typeof message === "string" ? message : String(error);
  if (reported.has(text) || reported.size >= MAX_PER_START) return;
  reported.add(text);
  void fetch(`${resolveApiBaseUrl()}/api/errors`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "phone",
      place: screen,
      name: name?.slice(0, 100),
      message: text.slice(0, 2000),
      stack: stack?.slice(0, 6000),
      appVersion: Constants.expoConfig?.version,
    }),
  }).catch(() => {});
}

interface GlobalErrors {
  getGlobalHandler?: () => (error: unknown, isFatal?: boolean) => void;
  setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
}

/** Report errors outside of screens too, such as in a timer, and then handle them as before. */
export function reportUnhandledErrors(): void {
  const errors = (globalThis as { ErrorUtils?: GlobalErrors }).ErrorUtils;
  if (!errors?.getGlobalHandler || !errors.setGlobalHandler) return;
  const handle = errors.getGlobalHandler();
  errors.setGlobalHandler((error, isFatal) => {
    reportCrash(error, "outside a screen");
    handle(error, isFatal);
  });
}
