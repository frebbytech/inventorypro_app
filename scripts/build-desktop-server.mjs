// Builds the Next.js server that the desktop app starts, with its own production
// dependencies from package-lock.json.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const standalone = path.join(root, ".next/standalone");
const installDir = path.join(root, "temp-prod-deps");

execSync("npx next build --webpack", { cwd: root, stdio: "inherit" });
fs.cpSync(path.join(root, "public"), path.join(standalone, "public"), { recursive: true });
fs.cpSync(path.join(root, ".next/static"), path.join(standalone, ".next/static"), {
  recursive: true,
});

fs.rmSync(installDir, { recursive: true, force: true });
fs.mkdirSync(installDir);
for (const file of ["package.json", "package-lock.json"]) {
  fs.copyFileSync(path.join(root, file), path.join(installDir, file));
}
execSync("npm ci --omit=dev", { cwd: installDir, stdio: "inherit" });

const modules = path.join(standalone, "node_modules");
fs.rmSync(modules, { recursive: true, force: true });
fs.cpSync(path.join(installDir, "node_modules"), modules, { recursive: true });
fs.rmSync(installDir, { recursive: true, force: true });
