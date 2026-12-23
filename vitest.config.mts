import path from "node:path";
import { defineConfig } from "vitest/config";

const fromRoot = (relative: string) =>
  path.resolve(import.meta.dirname, relative);

const mocks = {
  "server-only": fromRoot("tests/mocks/server-only.ts"),
  "expo-constants": fromRoot("tests/mocks/expo-constants.ts"),
  "react-native": fromRoot("tests/mocks/react-native.ts"),
};

const phoneMocks = Object.fromEntries(
  [
    "expo-crypto",
    "expo-document-picker",
    "expo-file-system",
    "expo-secure-store",
    "expo-sqlite",
  ].map((name) => [name, fromRoot(`tests/mocks/${name}.ts`)]),
);

export default defineConfig({
  test: {
    environment: "node",
    pool: "forks",
    testTimeout: 30000,
    hookTimeout: 30000,
    projects: [
      {
        extends: true,
        resolve: { alias: { "@": fromRoot("src"), ...mocks } },
        test: {
          name: "server",
          include: ["tests/*.test.ts"],
          setupFiles: ["./tests/setup.ts"],
        },
      },
      {
        // In the phone app "@/" means mobile/src. These need `npm ci --prefix mobile`.
        extends: true,
        resolve: {
          alias: {
            "@": fromRoot("mobile/src"),
            ...mocks,
            ...phoneMocks,
          },
        },
        test: {
          name: "mobile",
          include: ["tests/mobile/*.test.ts"],
          // Drizzle loads expo-sqlite itself, so it must get the mock too.
          server: { deps: { inline: [/drizzle-orm/] } },
        },
      },
    ],
  },
});
