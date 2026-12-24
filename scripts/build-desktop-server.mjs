// Builds the Next.js server that the desktop app starts.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const standalone = path.join(root, ".next/standalone");
const copy = (from, to) =>
  fs.cpSync(path.join(root, from), path.join(standalone, to), { recursive: true });

execSync("npx next build --webpack", { cwd: root, stdio: "inherit" });

// Next.js copies whatever it thinks that the server may read. Of the project's own files the
// installer gets only these, and never settings with secrets or a database.
const OWN_FILES = new Set([".next", "node_modules", "package.json", "server.js"]);
for (const name of fs.readdirSync(standalone)) {
  if (!OWN_FILES.has(name)) fs.rmSync(path.join(standalone, name), { recursive: true });
}
copy(".next/static", ".next/static");
for (const name of ["assets", "icons"]) copy(`public/${name}`, `public/${name}`);
copy("public/images/logo.png", "public/images/logo.png");

// Loaded by name while running, which Next.js does not see.
for (const name of ["sqlite3", "@libsql", "@img"]) copy(`node_modules/${name}`, `node_modules/${name}`);

const files = fs.readdirSync(standalone, { recursive: true });
const secret = files.find((file) => /(^|[\\/])\.env|\.(db|sqlite3|pem|pfx)$/.test(file));
if (secret) throw new Error(`The desktop server must not contain ${secret}.`);
