import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import db from "@/db/knex";
import { GET as getAppHealth } from "@/app/api/health/route";
import { GET as getMobileHealth } from "@/app/api/mobile/v1/health/route";
import {
  getProductionOpsSnapshot,
  isPrivateOrLoopbackHost,
  revokeBoundPushDevice,
  sanitizeDatabaseTargetLabel,
} from "@/lib/ops";
import { ensureAuthSchema } from "@/lib/auth";
import { getJwtSigningSecretBytes } from "@/lib/env-secrets";
import { decrypt, encrypt } from "@/lib/encryption";
import { registerMobilePushToken } from "@/lib/pushNotifications";
import { DEFAULT_TENANT_ID, ensureMultiTenantSchema } from "@/lib/tenant";

describe("Production Ops & Cloud Account Binding", () => {
  beforeAll(async () => {
    await ensureAuthSchema();
    await ensureMultiTenantSchema();
  });

  it("returns database-aware readiness from /api/health and /api/mobile/v1/health", async () => {
    const appRes = await getAppHealth();
    expect(appRes.status).toBe(200);
    const appJson = await appRes.json();
    expect(appJson.ok).toBe(true);
    expect(appJson.status).toBe("healthy");
    expect(appJson.db?.connected).toBe(true);
    expect(typeof appJson.db?.latencyMs).toBe("number");

    const mobileRes = await getMobileHealth();
    expect(mobileRes.status).toBe(200);
    const mobileJson = await mobileRes.json();
    expect(mobileJson.ok).toBe(true);
    expect(mobileJson.dbOk).toBe(true);
  });

  it("collects ops snapshot with masked push tokens, secret audit metadata, and revokes bound devices", async () => {
    const adminUser = await db("users")
      .where({ tenant_id: DEFAULT_TENANT_ID })
      .first("id");
    expect(adminUser?.id).toBeTruthy();

    const registered = await registerMobilePushToken({
      tenantId: DEFAULT_TENANT_ID,
      userId: String(adminUser.id),
      token: "ExponentPushToken[ops_test_device_token_987654]",
      platform: "android",
      deviceName: "Ops Counter Tablet",
    });

    const snapshot = await getProductionOpsSnapshot();
    expect(snapshot.database.connected).toBe(true);
    expect(snapshot.mobileCloud.androidPackage).toBe("com.frebbytech.inventorypro");
    expect(snapshot.envAudit.some((e) => e.key === "JWT_SECRET")).toBe(true);
    expect(snapshot.envAudit.some((e) => e.key === "CRON_SECRET")).toBe(true);

    // Ensure sensitive tokens are masked in snapshot output
    const found = snapshot.deviceStats.devices.find(
      (d) => d.id === registered.id,
    );
    expect(found).toBeDefined();
    expect(found?.isActive).toBe(true);
    expect(found?.maskedToken).toContain("••••987654");
    expect(found?.maskedToken).not.toContain("ops_test_device_token");

    // Verify Super Admin revocation deactivates the bound push token
    const revoked = await revokeBoundPushDevice(registered.id);
    expect(revoked).toBe(true);

    const afterRevoke = await getProductionOpsSnapshot();
    const updated = afterRevoke.deviceStats.devices.find(
      (d) => d.id === registered.id,
    );
    expect(updated?.isActive).toBe(false);
  });

  it("sanitizes database target labels and blocks SSRF loopback/private hosts", () => {
    const prevUrl = process.env.DATABASE_URL;
    try {
      process.env.DATABASE_URL =
        "libsql://inventory-prod.turso.io?authToken=super-secret-token";
      const sanitized = sanitizeDatabaseTargetLabel();
      expect(sanitized.driver).toBe("turso_remote");
      expect(sanitized.targetLabel).toBe("libsql://inventory-prod.turso.io");
      expect(sanitized.targetLabel).not.toContain("super-secret-token");
    } finally {
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;
    }

    expect(isPrivateOrLoopbackHost("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackHost("localhost")).toBe(true);
    expect(isPrivateOrLoopbackHost("169.254.169.254")).toBe(true);
    expect(isPrivateOrLoopbackHost("10.0.0.5")).toBe(true);
    expect(isPrivateOrLoopbackHost("192.168.1.25")).toBe(true);
    expect(isPrivateOrLoopbackHost("api.inventorypro.example.com")).toBe(false);
  });

  it("enforces least-privilege GitHub workflow lockdown and verifies EAS environment config", () => {
    const root = process.cwd();
    const ciYml = fs.readFileSync(
      path.join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    const cronYml = fs.readFileSync(
      path.join(root, ".github/workflows/eod-report-cron.yml"),
      "utf8",
    );
    const releaseYml = fs.readFileSync(
      path.join(root, ".github/workflows/mobile-release.yml"),
      "utf8",
    );

    expect(ciYml).toContain("permissions:\n  contents: read");
    expect(cronYml).toContain("permissions: {}");
    expect(releaseYml).toContain("permissions:\n  contents: read");
    expect(releaseYml).toContain("environment: ${{ inputs.profile }}");
    expect(releaseYml).toContain("refs/heads/main");
    // Ensure workflow_dispatch inputs are never raw-interpolated inside shell run blocks
    expect(releaseYml).not.toMatch(/run:.*\$\{\{\s*inputs\./);

    const verifyOutput = execFileSync(
      "node",
      [path.join(root, "scripts/verify-eas-secrets.mjs")],
      { encoding: "utf8" },
    );
    expect(verifyOutput).toContain("Verification complete (0 errors).");
  });

  it("enforces strict ops-preflight checks and passes only with strong non-placeholder secrets", () => {
    const root = process.cwd();
    const scriptPath = path.join(root, "scripts/ops-preflight.mjs");

    // Clean environment with placeholder JWT should fail --strict
    const failRun = spawnSync("node", [scriptPath, "--strict"], {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH || "",
        HOME: process.env.HOME || "",
        NODE_ENV: "production",
        JWT_SECRET: "replace-with-a-strong-random-secret",
        CRON_SECRET: "short",
        SUPER_ADMIN_PASSWORD: "SuperAdmin123!",
        ENCRYPTION_KEY: "inventorypro_default_encryption_secret_2026_change_in_prod",
      },
    });
    expect(failRun.status).toBe(1);
    expect(failRun.stdout).toContain("DEFAULT: JWT_SECRET");
    expect(failRun.stdout).toContain("Action required:");

    // Valid secrets passed via temporary --env-file should pass cleanly without printing values
    const tmpEnvFile = path.join(
      os.tmpdir(),
      `invpro-ops-test-${process.pid}-${Date.now()}.env`,
    );
    const strongJwt = "prod_jwt_super_strong_random_key_9f8e7d6c5b4a";
    const strongCron = "prod_cron_bearer_secret_4455667788";
    const strongSuperPwd = "StrongProdOperator#2026!";
    const strongEnc = "a".repeat(64);
    const strongExpo = "expo_token_prod_value_1234567890";

    try {
      fs.writeFileSync(
        tmpEnvFile,
        [
          `JWT_SECRET=${strongJwt}`,
          `CRON_SECRET=${strongCron}`,
          `SUPER_ADMIN_PASSWORD=${strongSuperPwd}`,
          `ENCRYPTION_KEY=${strongEnc}`,
          `EXPO_ACCESS_TOKEN=${strongExpo}`,
          `EXPO_PUBLIC_EAS_PROJECT_ID=327e9bf7-f38c-44a6-a3be-bf14f6609d54`,
          `MOBILE_API_BASE_URL=https://pos.inventorypro.example.com`,
        ].join("\n"),
        "utf8",
      );

      const passRun = spawnSync(
        "node",
        [scriptPath, "--strict", `--env-file=${tmpEnvFile}`],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH || "",
            HOME: process.env.HOME || "",
            NODE_ENV: "production",
          },
        },
      );
      expect(passRun.status).toBe(0);
      expect(passRun.stdout).toContain("Preflight complete (0 blocking issues).");
      // Secret values must never appear in script output
      expect(passRun.stdout).not.toContain(strongJwt);
      expect(passRun.stdout).not.toContain(strongCron);
      expect(passRun.stdout).not.toContain(strongSuperPwd);
      expect(passRun.stdout).not.toContain(strongEnc);
      expect(passRun.stdout).not.toContain(strongExpo);
    } finally {
      if (fs.existsSync(tmpEnvFile)) {
        fs.unlinkSync(tmpEnvFile);
      }
    }
  });

  it("refuses static placeholder JWT and encryption fallbacks when NODE_ENV is production", () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    const prevEnc = process.env.ENCRYPTION_KEY;
    const env = process.env as Record<string, string | undefined>;

    try {
      env.NODE_ENV = "production";
      env.JWT_SECRET = "inventorypro_default_jwt_secret_key_2026_change_in_prod";
      env.ENCRYPTION_KEY = "replace-with-a-strong-random-secret";

      const keyBytes1 = getJwtSigningSecretBytes();
      const keyBytes2 = getJwtSigningSecretBytes();
      const decoded1 = new TextDecoder().decode(keyBytes1);

      expect(keyBytes1.byteLength).toBe(32);
      expect(decoded1).not.toBe(
        "inventorypro_default_jwt_secret_key_2026_change_in_prod",
      );
      expect(Buffer.from(keyBytes1).equals(Buffer.from(keyBytes2))).toBe(true);

      const ciphertext = encrypt("smtp-secret-value");
      expect(ciphertext).toContain(":");
      expect(decrypt(ciphertext)).toBe("smtp-secret-value");
    } finally {
      if (prevNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = prevNodeEnv;
      if (prevJwt === undefined) delete env.JWT_SECRET;
      else env.JWT_SECRET = prevJwt;
      if (prevEnc === undefined) delete env.ENCRYPTION_KEY;
      else env.ENCRYPTION_KEY = prevEnc;
    }
  });
});

