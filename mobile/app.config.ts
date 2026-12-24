import type { ConfigContext, ExpoConfig } from "expo/config";

type MinimalFs = { existsSync: (filePath: string) => boolean };
type MinimalPath = { join: (...segments: string[]) => string };

function hasLocalGoogleServicesFile(projectRoot: string): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as MinimalFs;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as MinimalPath;
    return fs.existsSync(path.join(projectRoot || ".", "google-services.json"));
  } catch {
    return false;
  }
}

export default ({ config, projectRoot }: ConfigContext): ExpoConfig => {
  const existingExtra = (config.extra ?? {}) as Record<string, unknown>;
  const existingEas = (existingExtra.eas ?? {}) as Record<string, unknown>;

  const envProjectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID?.trim();
  const projectId =
    (typeof existingEas.projectId === "string" &&
      existingEas.projectId.trim()) ||
    envProjectId ||
    "";

  const envApiBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL?.trim();
  const apiBaseUrl =
    envApiBaseUrl ||
    (typeof existingExtra.apiBaseUrl === "string"
      ? existingExtra.apiBaseUrl.trim()
      : "");

  // Set by EAS. A release build must know its server, and must not carry the developer menu.
  const profile = process.env.EAS_BUILD_PROFILE;
  if ((profile === "production" || profile === "preview") && !/^https:\/\/[^/]/.test(apiBaseUrl)) {
    throw new Error(
      `EXPO_PUBLIC_API_BASE_URL must be the https address of the server for a ${profile} build. Set it with "eas env:create".`,
    );
  }
  const plugins = [...(config.plugins ?? [])];
  if (!profile || profile === "development") plugins.push("expo-dev-client");

  const envOwner = process.env.EXPO_OWNER?.trim();
  const owner =
    envOwner || (typeof config.owner === "string" ? config.owner.trim() : "");

  const existingUpdates = config.updates ?? {};
  const updatesUrl =
    existingUpdates.url ||
    (projectId ? `https://u.expo.dev/${projectId}` : undefined);

  const envGoogleServices = process.env.GOOGLE_SERVICES_JSON?.trim();
  const googleServicesFile =
    envGoogleServices ||
    (hasLocalGoogleServicesFile(projectRoot)
      ? "./google-services.json"
      : config.android?.googleServicesFile);

  return {
    ...config,
    name: config.name ?? "Inventory Pro",
    slug: config.slug ?? "inventory-pro",
    plugins,
    ...(owner ? { owner } : {}),
    updates: {
      ...existingUpdates,
      ...(updatesUrl ? { url: updatesUrl } : {}),
    },
    extra: {
      ...existingExtra,
      apiBaseUrl,
      ...(projectId
        ? {
            eas: {
              ...existingEas,
              projectId,
            },
          }
        : {}),
    },
    android: {
      ...config.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
  };
};
