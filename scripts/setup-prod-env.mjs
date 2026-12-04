import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const root = process.cwd();

const shouldPrint = args.includes("--print");
const shouldRotate = args.includes("--rotate");

function getWriteTargetArg() {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--write") return ".env.production.local";
    if (arg.startsWith("--write=")) {
      return arg.slice("--write=".length).trim() || ".env.production.local";
    }
    if (arg === "--env-file" && args[i + 1]) {
      return args[i + 1].trim();
    }
  }
  return "";
}

function getFlagValue(name) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith(`--${name}=`)) {
      return arg.slice(`--${name}=`.length).trim();
    }
    if (arg === `--${name}` && args[i + 1]) {
      return args[i + 1].trim();
    }
  }
  return "";
}

const PLACEHOLDERS = new Set([
  "inventorypro_default_jwt_secret_key_2026_change_in_prod",
  "inventorypro_default_encryption_secret_2026_change_in_prod",
  "inventorypro-vitest-secret-key-2026",
  "inventorypro-vitest-enc-key-32bytes!",
  "e2e-playwright-secret-key-at-least-32-chars",
  "replace-with-a-strong-random-secret",
  "replace-with-super-admin-password",
  "superadmin123!",
  "admin123!",
  "admin123",
  "changeme",
  "password",
  "secret",
]);

function isPlaceholderOrWeak(val) {
  const trimmed = (val || "").trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return (
    PLACEHOLDERS.has(trimmed) ||
    PLACEHOLDERS.has(lower) ||
    lower.startsWith("replace-with-")
  );
}

function generateJwtSecret() {
  return crypto.randomBytes(48).toString("base64url");
}

function generateEncryptionKeyHex() {
  return crypto.randomBytes(32).toString("hex");
}

function generateCronSecret() {
  return crypto.randomBytes(32).toString("base64url");
}

function generateSuperAdminPassword() {
  return `InvPro!${crypto.randomBytes(18).toString("base64url")}`;
}

function parseEnvContent(content) {
  const entries = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIndex = cleaned.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = cleaned.slice(0, eqIndex).trim();
    if (!/^[A-Z0-9_]+$/i.test(key)) continue;
    let val = cleaned.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    entries[key] = val;
  }
  return entries;
}

function isAllowedGitignoredEnvPath(targetPath) {
  const resolved = path.resolve(root, targetPath);
  const rel = path.relative(root, resolved).replace(/\\/g, "/");
  const base = path.basename(resolved);

  // Allow writing outside repo (e.g. temp dirs or /etc/inventorypro/env) or gitignored env filenames at repo root
  if (rel.startsWith("..")) {
    return true;
  }
  if (rel.includes("/")) {
    return false;
  }
  if (base === ".env.example" || base === ".gitignore") {
    return false;
  }
  return /^\.env(\.production)?\.local$|^\.env\.production$|^\.env$/.test(
    base,
  );
}

const writeTarget = getWriteTargetArg();
const publicUrlArg = getFlagValue("url");
const dbUrlArg = getFlagValue("db-url");
const dbTokenArg = getFlagValue("db-token");

// Default safe status mode: never prints secrets
if (!shouldPrint && !writeTarget) {
  const keys = [
    "JWT_SECRET",
    "ENCRYPTION_KEY",
    "CRON_SECRET",
    "SUPER_ADMIN_PASSWORD",
    "MOBILE_API_BASE_URL",
    "DATABASE_URL",
    "DATABASE_AUTH_TOKEN",
    "EXPO_PUBLIC_EAS_PROJECT_ID",
    "EXPO_ACCESS_TOKEN",
    "FIREBASE_STORAGE_BUCKET",
  ];
  console.log("=== InventoryPro Production Secret Setup Utility ===");
  console.log("Safe status check (secret values hidden):\n");
  for (const key of keys) {
    const raw = (process.env[key] || "").trim();
    const state = !raw
      ? "UNSET"
      : isPlaceholderOrWeak(raw)
        ? "PLACEHOLDER"
        : "CONFIGURED";
    console.log(`- ${key}: ${state}`);
  }
  console.log("\nNext commands:");
  console.log(
    "  1. Generate fresh random secrets to paste into your hosting dashboard:",
  );
  console.log("     npm run ops:setup-env -- --print");
  console.log(
    "  2. Or write a gitignored local production env file (0600 permissions):",
  );
  console.log("     npm run ops:setup-env -- --write=.env.production.local");
  console.log("  3. Validate strict production readiness:");
  console.log("     npm run ops:check:strict");
  process.exit(0);
}

function buildSecretEntries(existing = {}) {
  const pickSecret = (key, generator, minLen = 16) => {
    const current = (existing[key] || "").trim();
    if (
      !shouldRotate &&
      current &&
      !isPlaceholderOrWeak(current) &&
      current.length >= minLen
    ) {
      return current;
    }
    return generator();
  };

  const mobileUrl =
    publicUrlArg ||
    (existing.MOBILE_API_BASE_URL || process.env.MOBILE_API_BASE_URL || "").trim();
  const nextPublicAppUrl =
    publicUrlArg ||
    (existing.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || "").trim();
  const dbUrl =
    dbUrlArg ||
    (existing.DATABASE_URL || process.env.DATABASE_URL || "./inventory_pro.db").trim();
  const dbToken =
    dbTokenArg ||
    (existing.DATABASE_AUTH_TOKEN || process.env.DATABASE_AUTH_TOKEN || "").trim();

  return {
    NODE_ENV: "production",
    DATABASE_URL: dbUrl,
    DATABASE_AUTH_TOKEN: dbToken,
    JWT_SECRET: pickSecret("JWT_SECRET", generateJwtSecret, 24),
    ENCRYPTION_KEY: pickSecret("ENCRYPTION_KEY", generateEncryptionKeyHex, 32),
    CRON_SECRET: pickSecret("CRON_SECRET", generateCronSecret, 16),
    SUPER_ADMIN_EMAIL:
      (existing.SUPER_ADMIN_EMAIL ||
        process.env.SUPER_ADMIN_EMAIL ||
        "superadmin@inventorypro.app").trim(),
    SUPER_ADMIN_USERNAME:
      (existing.SUPER_ADMIN_USERNAME ||
        process.env.SUPER_ADMIN_USERNAME ||
        "superadmin").trim(),
    SUPER_ADMIN_PASSWORD: pickSecret(
      "SUPER_ADMIN_PASSWORD",
      generateSuperAdminPassword,
      10,
    ),
    BUSINESS_TIMEZONE:
      (existing.BUSINESS_TIMEZONE ||
        process.env.BUSINESS_TIMEZONE ||
        "Africa/Accra").trim(),
    NEXT_PUBLIC_APP_URL: nextPublicAppUrl,
    MOBILE_API_BASE_URL: mobileUrl,
    EXPO_PUBLIC_API_BASE_URL: mobileUrl,
    EXPO_OWNER: (existing.EXPO_OWNER || process.env.EXPO_OWNER || "").trim(),
    EXPO_PUBLIC_EAS_PROJECT_ID:
      (existing.EXPO_PUBLIC_EAS_PROJECT_ID ||
        process.env.EXPO_PUBLIC_EAS_PROJECT_ID ||
        "327e9bf7-f38c-44a6-a3be-bf14f6609d54").trim(),
    EXPO_ACCESS_TOKEN:
      (existing.EXPO_ACCESS_TOKEN || process.env.EXPO_ACCESS_TOKEN || "").trim(),
    FIREBASE_PROJECT_ID:
      (existing.FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || "").trim(),
    FIREBASE_STORAGE_BUCKET:
      (existing.FIREBASE_STORAGE_BUCKET ||
        process.env.FIREBASE_STORAGE_BUCKET ||
        "").trim(),
    FIREBASE_SERVICE_ACCOUNT_JSON:
      (existing.FIREBASE_SERVICE_ACCOUNT_JSON ||
        process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
        "").trim(),
    FIREBASE_STORAGE_REQUIRED:
      (existing.FIREBASE_STORAGE_REQUIRED ||
        process.env.FIREBASE_STORAGE_REQUIRED ||
        "false").trim(),
  };
}

if (writeTarget) {
  if (!isAllowedGitignoredEnvPath(writeTarget)) {
    console.error(
      `[FAIL] Refusing to write env secrets to non-gitignored or tracked path: ${writeTarget}`,
    );
    process.exit(1);
  }

  const resolvedTarget = path.resolve(root, writeTarget);
  let existingEntries = {};
  if (fs.existsSync(resolvedTarget)) {
    existingEntries = parseEnvContent(fs.readFileSync(resolvedTarget, "utf8"));
  }

  const entries = buildSecretEntries(existingEntries);
  const lines = [
    "# InventoryPro Production Environment Secrets (generated locally; DO NOT COMMIT)",
    ...Object.entries(entries).map(([key, value]) => `${key}=${value}`),
    "",
  ];

  fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
  fs.writeFileSync(resolvedTarget, lines.join("\n"), {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(resolvedTarget, 0o600);
  } catch {
    // ignore chmod failures on restricted filesystems
  }

  const displayPath = path.relative(root, resolvedTarget) || resolvedTarget;
  console.log(
    `[PASS] Wrote ${Object.keys(entries).length} production env keys to ${displayPath} (mode 0600; values hidden).`,
  );
  console.log(
    "Next: Fill cloud provider keys (EXPO_ACCESS_TOKEN, DATABASE_URL, DATABASE_AUTH_TOKEN, MOBILE_API_BASE_URL) and verify with:",
  );
  console.log(`  npm run ops:check:strict -- --env-file=${displayPath}`);
  process.exit(0);
}

// Explicit --print mode for copying into hosting provider secret manager
const printedEntries = buildSecretEntries();
console.log("# InventoryPro Generated Production Environment Variables");
console.log("# Paste these into Vercel / Railway / Render / Fly.io Environment Settings (never commit them):");
for (const [key, value] of Object.entries(printedEntries)) {
  console.log(`${key}=${value}`);
}
