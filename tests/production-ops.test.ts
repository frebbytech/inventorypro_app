import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { beforeAll, describe, expect, it, vi } from "vitest";
import db from "@/db/knex";
import { GET as getAppHealth } from "@/app/api/health/route";
import { GET as getMobileHealth } from "@/app/api/mobile/v1/health/route";
import {
  getProductionOpsSnapshot,
  revokeBoundPushDevice,
  sanitizeDatabaseTargetLabel,
} from "@/lib/ops";
import { isPrivateOrLoopbackHost } from "@/lib/network-hosts";
import { assertProductionSettings } from "@/lib/startup-checks";
import { ensureAuthSchema } from "@/lib/auth";
import { getJwtSigningSecretBytes } from "@/lib/env-secrets";
import { decrypt, encrypt } from "@/lib/encryption";
import { registerMobilePushToken } from "@/lib/pushNotifications";
import {
  getConfiguredSuperAdminSeedPassword,
  getSuperAdminBootstrapState,
  ROOT_SUPER_ADMIN_ID,
} from "@/lib/super-admin";
import { claimInitialSuperAdmin } from "@/actions/super-admin";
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
    expect(snapshot.envAudit.some((e) => e.key === "DATABASE_URL")).toBe(true);
    expect(snapshot.envAudit.some((e) => e.key === "MOBILE_API_BASE_URL")).toBe(
      true,
    );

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
    expect(isPrivateOrLoopbackHost("[::ffff:127.0.0.1]")).toBe(true);
    expect(isPrivateOrLoopbackHost("fd00::1")).toBe(true);
    expect(isPrivateOrLoopbackHost("api.inventorypro.example.com")).toBe(false);
    expect(isPrivateOrLoopbackHost("fcmail.example.com")).toBe(false);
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

    // Vercel / strict Firebase storage requires service account credentials
    const firebaseFailRun = spawnSync("node", [scriptPath, "--strict"], {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH || "",
        HOME: process.env.HOME || "",
        NODE_ENV: "production",
        VERCEL: "1",
        JWT_SECRET: "prod_jwt_super_strong_random_key_9f8e7d6c5b4a",
        CRON_SECRET: "prod_cron_bearer_secret_4455667788",
        SUPER_ADMIN_PASSWORD: "StrongProdOperator#2026!",
        ENCRYPTION_KEY: "a".repeat(64),
        EXPO_ACCESS_TOKEN: "expo_token_prod_value_1234567890",
      },
    });
    expect(firebaseFailRun.status).toBe(1);
    expect(firebaseFailRun.stdout).toContain(
      "Firebase Admin service account credentials missing",
    );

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

  it("refuses to run in production with missing or placeholder settings", () => {
    try {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("SUPER_ADMIN_PASSWORD", "SuperAdmin123!");
      expect(getConfiguredSuperAdminSeedPassword().password).toBeNull();

      vi.stubEnv("JWT_SECRET", "replace-with-a-strong-random-secret");
      vi.stubEnv("ENCRYPTION_KEY", "replace-with-a-strong-random-secret");
      vi.stubEnv("DATABASE_URL", "libsql://shop.example.com");
      vi.stubEnv("DATABASE_AUTH_TOKEN", "");
      expect(() => getJwtSigningSecretBytes()).toThrow(/JWT_SECRET/);
      expect(() => encrypt("smtp-secret-value")).toThrow(/JWT_SECRET/);
      // Both problems are named together, so they can be fixed in one go
      expect(() => assertProductionSettings()).toThrow(
        /JWT_SECRET[\s\S]*DATABASE_AUTH_TOKEN/,
      );

      vi.stubEnv("DATABASE_URL", "");
      expect(() => assertProductionSettings()).toThrow(/DATABASE_URL/);

      vi.stubEnv("JWT_SECRET", "a-long-random-value-for-this-test-only");
      vi.stubEnv("DATABASE_URL", "./shop.db");
      expect(() => assertProductionSettings()).not.toThrow();
      expect(decrypt(encrypt("smtp-secret-value"))).toBe("smtp-secret-value");

      vi.stubEnv("VERCEL", "1");
      expect(() => assertProductionSettings()).toThrow(/local file/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lets the desktop app run on its own local data and secret", () => {
    try {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("JWT_SECRET", "");
      vi.stubEnv("DATABASE_URL", "");
      vi.stubEnv("INVENTORYPRO_RUNTIME", "desktop");
      vi.stubEnv("INVENTORYPRO_DESKTOP_SECRET", "secret-made-on-this-computer");
      expect(() => assertProductionSettings()).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("locks first-run Super Admin claim after initial account creation and enforces strong passwords", async () => {
    const existingRows = await db("super_admins").select("*");
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSuperPwd = process.env.SUPER_ADMIN_PASSWORD;
    const env = process.env as Record<string, string | undefined>;

    try {
      env.NODE_ENV = "production";
      delete env.SUPER_ADMIN_PASSWORD;
      await db("super_admins").del();

      const beforeState = await getSuperAdminBootstrapState();
      expect(beforeState.bootstrapRequired).toBe(true);
      expect(beforeState.claimAllowed).toBe(false);

      // A public production site must never hand the platform to whoever asks first
      const productionClaim = await claimInitialSuperAdmin({
        username: "rootop",
        email: "rootop@inventorypro.app",
        password: "StrongOperatorPass#2026!",
      });
      expect(productionClaim.success).toBe(false);
      expect(await db("super_admins").first("id")).toBeUndefined();

      env.NODE_ENV = "test";

      const weakClaim = await claimInitialSuperAdmin({
        username: "rootop",
        email: "rootop@inventorypro.app",
        password: "SuperAdmin123!",
      });
      expect(weakClaim.success).toBe(false);

      const validClaim = await claimInitialSuperAdmin({
        username: "rootop",
        email: "rootop@inventorypro.app",
        fullname: "Root Operator",
        password: "StrongOperatorPass#2026!",
      });
      expect(validClaim.success).toBe(true);
      expect(validClaim.data?.id).toBe(ROOT_SUPER_ADMIN_ID);

      const secondClaim = await claimInitialSuperAdmin({
        username: "hijack",
        email: "hijack@inventorypro.app",
        password: "AnotherStrongPassword#99!",
      });
      expect(secondClaim.success).toBe(false);
    } finally {
      await db("super_admins").del();
      if (existingRows.length > 0) {
        await db("super_admins").insert(existingRows);
      }
      if (prevNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = prevNodeEnv;
      if (prevSuperPwd === undefined) delete env.SUPER_ADMIN_PASSWORD;
      else env.SUPER_ADMIN_PASSWORD = prevSuperPwd;
    }
  });

  it("generates production secrets safely via ops:setup-env without leaking them or writing tracked files", () => {
    const root = process.cwd();
    const setupScript = path.join(root, "scripts/setup-prod-env.mjs");
    const preflightScript = path.join(root, "scripts/ops-preflight.mjs");

    // Default safe status mode prints state without generating/printing secrets
    const statusRun = spawnSync("node", [setupScript], {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH || "",
        HOME: process.env.HOME || "",
        NODE_ENV: "production",
      },
    });
    expect(statusRun.status).toBe(0);
    expect(statusRun.stdout).toContain("Safe status check (secret values hidden)");
    expect(statusRun.stdout).not.toContain("InvPro!");

    // Refuses writing tracked templates
    const refuseTracked = spawnSync("node", [setupScript, "--write=.env.example"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(refuseTracked.status).toBe(1);
    expect(refuseTracked.stderr).toContain("Refusing to write");

    // --print outputs CSPRNG secrets for cloud dashboards
    const printRun = spawnSync("node", [setupScript, "--print"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(printRun.status).toBe(0);
    expect(printRun.stdout).toMatch(/^JWT_SECRET=.{32,}$/m);
    expect(printRun.stdout).toMatch(/^ENCRYPTION_KEY=[0-9a-f]{64}$/m);
    expect(printRun.stdout).toMatch(/^CRON_SECRET=.{32,}$/m);
    expect(printRun.stdout).toMatch(/^SUPER_ADMIN_PASSWORD=InvPro!.+/m);

    // --write to private path passes ops-preflight --strict once EXPO_ACCESS_TOKEN & MOBILE_API_BASE_URL are set
    const tmpOut = path.join(
      os.tmpdir(),
      `invpro-setup-env-${process.pid}-${Date.now()}.env.production.local`,
    );
    try {
      const writeRun = spawnSync(
        "node",
        [
          setupScript,
          `--write=${tmpOut}`,
          "--url=https://pos.inventorypro.example.com",
        ],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH || "",
            HOME: process.env.HOME || "",
            NODE_ENV: "production",
            EXPO_ACCESS_TOKEN: "expo_token_prod_value_1234567890",
          },
        },
      );
      expect(writeRun.status).toBe(0);
      expect(writeRun.stdout).toContain("(mode 0600; values hidden)");
      const writtenContent = fs.readFileSync(tmpOut, "utf8");
      expect(writtenContent).toContain("MOBILE_API_BASE_URL=https://pos.inventorypro.example.com");

      const verifyRun = spawnSync(
        "node",
        [preflightScript, "--strict", `--env-file=${tmpOut}`],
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
      expect(verifyRun.status).toBe(0);
    } finally {
      if (fs.existsSync(tmpOut)) {
        fs.unlinkSync(tmpOut);
      }
    }
  });
});

