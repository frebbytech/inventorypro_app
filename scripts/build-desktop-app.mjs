// Bundles the desktop app's own code (electron/) into dist-electron/, so that the installer
// needs no node_modules besides those of the server.
import path from "node:path";
import { build, context } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const options = {
  absWorkingDir: root,
  entryPoints: ["electron/main.ts", "electron/preload.ts"],
  outdir: "dist-electron",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
};

if (process.argv.includes("--watch")) await (await context(options)).watch();
else await build(options);
