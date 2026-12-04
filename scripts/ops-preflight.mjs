import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const strict = args.includes("--strict");
const root = process.cwd();

function getExplicitEnvFileArg() {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith("--env-file=")) {
      return arg.slice("--env-file=".length).trim();
    }
    if (arg === "--env-file" && args[i + 1]) {
      return args[i + 1].trim();
    }
  }
  return "";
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

function loadOptionalEnvFiles() {
  const explicitFile = getExplicitEnvFileArg();
  const candidates = [];
  if (explicitFile) {
    candidates.push(explicitFile);
  }
  if (strict || process.env.NODE_ENV === "production") {
    candidates.push(".env.production.local", ".env.local", ".env.production", ".env");
  } else {
    candidates.push(".env.local", ".env");
  }

  const protectedKeys = new Set(Object.keys(process.env));
  const loadedFiles = [];

  for (const relOrAbs of candidates) {
    const resolved = path.isAbsolute(relOrAbs)
      ? relOrAbs
      : path.join(root, relOrAbs);
    if (!fs.existsSync(resolved)) continue;
    try {
      const content = fs.readFileSync(resolved, "utf8");
      const parsed = parseEnvContent(content);
      for (const [key, value] of Object.entries(parsed)) {
        if (!protectedKeys.has(key) && process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
      loadedFiles.push(path.relative(root, resolved) || path.basename(resolved));
    } catch (err) {
      console.warn(
        `[WARN] Could not read env file (${path.basename(resolved)}): ${err instanceof Error ? err.message : "read error"}`,
      );
    }
  }

  if (explicitFile && loadedFiles.length === 0) {
    console.warn(`[WARN] Requested --env-file not found: ${explicitFile}`);
  }
  return loadedFiles;
}

const loadedEnvFiles = loadOptionalEnvFiles();

const requiredStoreAssets = [
  "mobile/assets/icon.png",
  "mobile/assets/adaptive-icon.png",
  "mobile/assets/splash-icon.png",
  "mobile/assets/notification-icon.png",
  "mobile/assets/favicon.png",
];

const PLACEHOLDER_SECRETS = new Set([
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
  const normalized = val.trim().toLowerCase();
  if (!normalized) return true;
  if (PLACEHOLDER_SECRETS.has(val.trim()) || PLACEHOLDER_SECRETS.has(normalized)) {
    return true;
  }
  return normalized.startsWith("replace-with-");
}

function isLoopbackHost(hostname) {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    clean === "localhost" ||
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "0.0.0.0" ||
    clean.endsWith(".local")
  );
}

function checkEnvVar(name, options = {}) {
  const val = (process.env[name] || "").trim();
  if (!val) {
    return { ok: false, status: "MISSING", note: `${name} is not set` };
  }
  if (isPlaceholderOrWeak(val) || options.rejectValues?.includes(val)) {
    return {
      ok: false,
      status: "DEFAULT",
      note: `${name} still uses a placeholder, test, or default secret`,
    };
  }
  if (options.validate) {
    const customError = options.validate(val);
    if (customError) {
      return { ok: false, status: "WEAK", note: customError };
    }
  } else if (options.minLength && val.length < options.minLength) {
    return {
      ok: false,
      status: "WEAK",
      note: `${name} is shorter than ${options.minLength} characters`,
    };
  }
  return { ok: true, status: "OK", note: `${name} configured` };
}

console.log("=== InventoryPro Production Ops & Cloud Binding Preflight ===");
console.log(`Mode: ${strict ? "STRICT (production gate)" : "ADVISORY"}`);
if (loadedEnvFiles.length > 0) {
  console.log(`Env files loaded (values hidden): ${loadedEnvFiles.join(", ")}`);
}
console.log("");

let criticalFailures = 0;

// 0. Gitignore & secret hygiene checks
const gitignorePath = path.join(root, ".gitignore");
if (fs.existsSync(gitignorePath)) {
  const gitignore = fs.readFileSync(gitignorePath, "utf8");
  const lines = gitignore.split(/\r?\n/).map((l) => l.trim());
  const ignoresEnv = lines.includes(".env") || lines.includes("*.env");
  const ignoresEnvProd = lines.includes(".env.production") || lines.includes("*.env");
  const ignoresEnvLocal = lines.includes(".env*.local");
  if (ignoresEnv && ignoresEnvProd && ignoresEnvLocal) {
    console.log("[PASS] .gitignore excludes .env, .env.production, and .env*.local");
  } else {
    console.error("[FAIL] .gitignore must exclude .env, .env.production, and .env*.local");
    criticalFailures += 1;
  }
}

if (process.env.GITHUB_ACTIONS === "true") {
  const leakedFiles = [".env", ".env.production", ".env.local"].filter((f) =>
    fs.existsSync(path.join(root, f)),
  );
  if (leakedFiles.length > 0) {
    console.error(
      `[FAIL] Unexpected env file(s) committed in CI workspace: ${leakedFiles.join(", ")}`,
    );
    criticalFailures += 1;
  } else {
    console.log("[PASS] CI workspace contains no committed .env secret files");
  }
}

// 1. Mobile config & store asset checks
const appJsonPath = path.join(root, "mobile/app.json");
const easJsonPath = path.join(root, "mobile/eas.json");
const appConfigTsPath = path.join(root, "mobile/app.config.ts");

let easProjectId = (process.env.EXPO_PUBLIC_EAS_PROJECT_ID || "").trim();
let easOwner = (process.env.EXPO_OWNER || "").trim();
let easBuildEnvsComplete = false;
try {
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, "utf8"));
  const easJson = JSON.parse(fs.readFileSync(easJsonPath, "utf8"));
  const fileProjectId = String(appJson?.expo?.extra?.eas?.projectId || "").trim();
  const fileOwner = String(appJson?.expo?.owner || "").trim();
  if (!easProjectId && fileProjectId) easProjectId = fileProjectId;
  if (!easOwner && fileOwner) easOwner = fileOwner;
  easBuildEnvsComplete = Boolean(
    easJson?.build?.development?.environment &&
      easJson?.build?.preview?.environment &&
      easJson?.build?.production?.environment,
  );
  console.log("[PASS] mobile/app.json & mobile/eas.json valid JSON");
} catch (err) {
  console.error("[FAIL] Invalid mobile/app.json or mobile/eas.json:", err);
  criticalFailures += 1;
}

if (fs.existsSync(appConfigTsPath)) {
  console.log("[PASS] mobile/app.config.ts dynamic cloud binding present");
} else {
  console.warn("[WARN] mobile/app.config.ts missing");
}

for (const assetRel of requiredStoreAssets) {
  const full = path.join(root, assetRel);
  if (!fs.existsSync(full)) {
    console.error(`[FAIL] Missing store asset: ${assetRel}`);
    criticalFailures += 1;
  }
}
console.log(`[PASS] Verified ${requiredStoreAssets.length} mobile store PNG assets`);

if (easProjectId) {
  console.log(
    `[PASS] Expo EAS projectId bound (${easProjectId}${easOwner ? `, owner: ${easOwner}` : ""})`,
  );
} else {
  console.log(
    "[WARN] Expo EAS projectId unbound (run `npm --prefix mobile run eas:init` or set EXPO_PUBLIC_EAS_PROJECT_ID)",
  );
  if (strict) criticalFailures += 1;
}

if (easBuildEnvsComplete) {
  console.log("[PASS] EAS build profiles bind development/preview/production environments");
} else {
  console.log("[WARN] One or more mobile/eas.json profiles lack explicit environment bindings");
}

const googleServicesEnv = (process.env.GOOGLE_SERVICES_JSON || "").trim();
const googleServicesLocal = fs.existsSync(path.join(root, "mobile/google-services.json"));
if (googleServicesEnv || googleServicesLocal) {
  console.log("[PASS] Android FCM google-services.json present for push builds");
} else {
  console.log(
    "[INFO] Local mobile/google-services.json absent (expected when stored as EAS GOOGLE_SERVICES_JSON file secret)",
  );
}

// 2. Environment & security guardrails (never prints secret values)
const envChecks = [
  checkEnvVar("JWT_SECRET", {
    minLength: 24,
  }),
  checkEnvVar("CRON_SECRET", { minLength: 16 }),
  checkEnvVar("SUPER_ADMIN_PASSWORD", {
    minLength: 8,
  }),
  checkEnvVar("ENCRYPTION_KEY", {
    validate: (val) => {
      if (/^[0-9a-fA-F]{64}$/.test(val) || val.length >= 16) return null;
      return "ENCRYPTION_KEY must be a 64-char hex string or at least 16 characters";
    },
  }),
  checkEnvVar("EXPO_ACCESS_TOKEN", { minLength: 16 }),
];

for (const result of envChecks) {
  const prefix = result.ok ? "[PASS]" : strict ? "[FAIL]" : "[WARN]";
  console.log(`${prefix} ${result.status}: ${result.note}`);
  if (!result.ok && strict) {
    criticalFailures += 1;
  }
}

const initialAdminPwd = (process.env.INITIAL_ADMIN_PASSWORD || "").trim();
if (initialAdminPwd) {
  if (isPlaceholderOrWeak(initialAdminPwd) || initialAdminPwd.length < 8) {
    const prefix = strict ? "[FAIL]" : "[WARN]";
    console.log(
      `${prefix} WEAK: INITIAL_ADMIN_PASSWORD uses a weak or default password`,
    );
    if (strict) criticalFailures += 1;
  } else {
    console.log("[PASS] OK: INITIAL_ADMIN_PASSWORD configured");
  }
} else {
  console.log(
    "[INFO] INITIAL_ADMIN_PASSWORD unset (only used when seeding a brand-new database)",
  );
}

const mobileApiUrl = (
  process.env.EXPO_PUBLIC_API_BASE_URL ||
  process.env.MOBILE_API_BASE_URL ||
  ""
).trim();
if (mobileApiUrl) {
  try {
    const parsedUrl = new URL(mobileApiUrl);
    const isHttps = parsedUrl.protocol === "https:";
    const loopback = isLoopbackHost(parsedUrl.hostname);
    if (strict && (!isHttps || loopback)) {
      console.error(
        `[FAIL] Mobile API URL must use a public https:// origin in strict mode (host: ${parsedUrl.hostname})`,
      );
      criticalFailures += 1;
    } else if (!isHttps || loopback) {
      console.log(
        `[WARN] Mobile API URL (${parsedUrl.origin}) is non-HTTPS or local; set public https:// URL for production`,
      );
    } else {
      console.log(
        `[PASS] OK: Mobile API base URL configured (${parsedUrl.origin})`,
      );
    }
  } catch {
    const prefix = strict ? "[FAIL]" : "[WARN]";
    console.log(
      `${prefix} INVALID: EXPO_PUBLIC_API_BASE_URL / MOBILE_API_BASE_URL is not a valid URL`,
    );
    if (strict) criticalFailures += 1;
  }
} else {
  console.log(
    "[INFO] Mobile API URL unset in current shell (configure in EAS Environment Variables or Super Admin Portal)",
  );
}

// 3. Database & storage writable check
const dbUrl = (process.env.DATABASE_URL || process.env.TURSO_DATABASE_URL || "").trim();
if (/^(libsql|https?|wss?):\/\//i.test(dbUrl)) {
  const tokenPresent = Boolean(
    (process.env.DATABASE_AUTH_TOKEN || process.env.TURSO_AUTH_TOKEN || "").trim(),
  );
  console.log(
    tokenPresent
      ? "[PASS] Remote Turso/libSQL URL & auth token configured"
      : "[WARN] Remote DATABASE_URL configured without DATABASE_AUTH_TOKEN",
  );
  if (!tokenPresent && strict) criticalFailures += 1;
} else if (process.env.VERCEL) {
  const prefix = strict ? "[FAIL]" : "[WARN]";
  console.log(
    `${prefix} Vercel deployment detected without remote Turso/libSQL DATABASE_URL (local SQLite is ephemeral)`,
  );
  if (strict) criticalFailures += 1;
} else {
  console.log(
    `[INFO] Database target: local SQLite (${dbUrl || "./inventory_pro.db"})`,
  );
}

const firebaseConfigPath = path.join(root, "firebase-applet-config.json");
let firebaseProjectId = (process.env.FIREBASE_PROJECT_ID || "").trim();
let firebaseBucket = (process.env.FIREBASE_STORAGE_BUCKET || "").trim();
if (fs.existsSync(firebaseConfigPath)) {
  try {
    const fb = JSON.parse(fs.readFileSync(firebaseConfigPath, "utf8"));
    if (fb?.projectId && fb.projectId !== "remixed-project-id") {
      if (!firebaseProjectId) firebaseProjectId = String(fb.projectId).trim();
      if (!firebaseBucket) firebaseBucket = String(fb?.storageBucket || "").trim();
    }
  } catch {
    // ignore malformed json
  }
}

if (firebaseBucket) {
  console.log(`[PASS] Firebase Storage bucket bound (${firebaseBucket})`);
} else {
  console.log(
    "[WARN] Firebase Storage bucket unbound (configure firebase-applet-config.json or FIREBASE_STORAGE_BUCKET)",
  );
  if (strict) criticalFailures += 1;
}

const firebaseRequired =
  Boolean(process.env.VERCEL) ||
  process.env.FIREBASE_STORAGE_REQUIRED === "true";
const rawServiceJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
const fbClientEmail = (process.env.FIREBASE_CLIENT_EMAIL || "").trim();
const fbPrivateKey = (process.env.FIREBASE_PRIVATE_KEY || "").trim();

let firebaseCredsValid = false;
let firebaseCredsNote = "";
if (rawServiceJson) {
  try {
    const parsedSa = JSON.parse(rawServiceJson);
    const hasSaFields = Boolean(
      (parsedSa.project_id || parsedSa.projectId) &&
        (parsedSa.client_email || parsedSa.clientEmail) &&
        (parsedSa.private_key || parsedSa.privateKey),
    );
    if (hasSaFields) {
      firebaseCredsValid = true;
      firebaseCredsNote = "FIREBASE_SERVICE_ACCOUNT_JSON configured";
    } else {
      firebaseCredsNote =
        "FIREBASE_SERVICE_ACCOUNT_JSON is missing project_id, client_email, or private_key";
    }
  } catch {
    firebaseCredsNote = "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON";
  }
} else if (fbClientEmail && fbPrivateKey && firebaseProjectId) {
  firebaseCredsValid = true;
  firebaseCredsNote =
    "FIREBASE_CLIENT_EMAIL & FIREBASE_PRIVATE_KEY configured";
}

if (firebaseCredsValid) {
  console.log(`[PASS] ${firebaseCredsNote}`);
} else if (firebaseCredsNote || firebaseRequired) {
  const prefix = strict ? "[FAIL]" : "[WARN]";
  console.log(
    `${prefix} ${
      firebaseCredsNote ||
      "Firebase Admin service account credentials missing while FIREBASE_STORAGE_REQUIRED/VERCEL is active"
    }`,
  );
  if (strict) criticalFailures += 1;
} else {
  console.log(
    "[INFO] Firebase Admin service account unset (using Application Default Credentials when available)",
  );
}

const uploadsDir = path.join(root, "public", "images");
try {
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.accessSync(uploadsDir, fs.constants.W_OK);
  console.log("[PASS] Media upload fallback directory public/images is writable");
} catch {
  if (firebaseBucket) {
    console.log(
      "[INFO] Media fallback public/images read-only (Firebase Storage active)",
    );
  } else {
    console.error("[FAIL] Media upload directory public/images is not writable");
    criticalFailures += 1;
  }
}

console.log(
  `\nPreflight complete (${criticalFailures} blocking issue${criticalFailures === 1 ? "" : "s"}).`,
);
if (criticalFailures > 0 && strict) {
  console.log(
    "Action required: Set missing or weak secrets in your hosting provider / EAS Secrets (or pass --env-file <path>) and re-run `npm run ops:check:strict`.",
  );
}
process.exit(criticalFailures > 0 ? 1 : 0);
