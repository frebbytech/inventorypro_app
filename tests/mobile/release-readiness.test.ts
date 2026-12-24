import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mobile = path.resolve(import.meta.dirname, "../../mobile");
// Loaded by path because the root type check resolves "@/" to the web app.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let theme: any;
beforeAll(async () => {
  theme = await import(path.join(mobile, "src/theme/tokens.ts"));
});

const ACCENTS = ["#3B82F6", "#10B981", "#F59E0B", "#FFFF00", "#8B5CF6", "#EF4444", "#0F172A", "#FFFFFF"];

describe.each(["light", "dark"] as const)("the %s theme", (mode) => {
  it.each(ACCENTS)("stays readable with the accent %s", (accent) => {
    const { colors } = theme.createTheme(mode, accent);
    expect(theme.contrastRatio(colors.primary, colors.primaryForeground)).toBeGreaterThanOrEqual(4.5);
    for (const page of [colors.background, colors.card]) {
      expect(theme.contrastRatio(colors.primaryText, page)).toBeGreaterThanOrEqual(4.5);
      expect(theme.contrastRatio(colors.tabBarActive, page)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("has readable grey, success, warning and danger text", () => {
    const { colors } = theme.createTheme(mode);
    for (const name of ["mutedForeground", "successText", "warningText", "dangerText"]) {
      expect(theme.contrastRatio(colors[name], colors.background), name).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("a build for the stores", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function configure(profile: string, server: string) {
    vi.stubEnv("EAS_BUILD_PROFILE", profile);
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", server);
    const { default: getConfig } = await import(path.join(mobile, "app.config.ts"));
    const { expo } = JSON.parse(fs.readFileSync(path.join(mobile, "app.json"), "utf8"));
    return getConfig({ config: expo, projectRoot: mobile });
  }

  it("needs the https address of the server", async () => {
    await expect(configure("production", "")).rejects.toThrow("EXPO_PUBLIC_API_BASE_URL");
    await expect(configure("preview", "http://192.168.1.5:3000")).rejects.toThrow("https");
    const config = await configure("production", "https://shop.example");
    expect(config.extra.apiBaseUrl).toBe("https://shop.example");
  });

  it("does not carry the developer menu", async () => {
    const release = await configure("production", "https://shop.example");
    expect(release.plugins).not.toContain("expo-dev-client");
    expect((await configure("development", "")).plugins).toContain("expo-dev-client");
  });

  it("has no screen files that the router cannot find", () => {
    const names = fs.readdirSync(path.join(mobile, "app"), { recursive: true }).map(String);
    expect(names.filter((name) => name.includes("%"))).toEqual([]);
  });
});
