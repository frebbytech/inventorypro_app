# Inventory Pro Mobile — Hardware, Push Notifications & Release Pipeline

## 1. Prerequisites
- Install dependencies inside `mobile/`:
  ```bash
  npm --prefix mobile install
  ```
- Authenticate with Expo EAS (for cloud builds & remote push tokens):
  ```bash
  cd mobile
  npx eas login
  npm run eas:init
  ```
  Running `eas init` populates `expo.extra.eas.projectId` inside `mobile/app.json`, enabling remote Expo Push Tokens and EAS Updates. You can also supply `EXPO_PUBLIC_EAS_PROJECT_ID` at build time as an environment fallback.

## 2. Store Assets & Verification Checks
Store branding assets live in `mobile/assets/` (`icon.png`, `adaptive-icon.png`, `splash-icon.png`, `notification-icon.png`, and `favicon.png`) and are wired into `mobile/app.json` alongside `expo-updates`, `expo-splash-screen`, `react-native-tcp-socket`, and `react-native-bluetooth-classic`.

```bash
npm --prefix mobile run typecheck
npm --prefix mobile run config:check
npm --prefix mobile run deps:check
```

Before each build, `npm run test:phone` in the main folder runs the app in a browser against a
real server: sign-in, a sale, and a sale made offline that uploads later. The texts and answers
for the app stores are in [store/LISTING.md](store/LISTING.md).

`mobile/app.config.ts` adds the developer menu (`expo-dev-client`) only to development builds, and
stops preview and production builds that have no https server address.

## 3. Build Profiles (`mobile/eas.json`) & OTA Updates
- **Development (`development`)**: Expo dev client APK/simulator build with full native hardware access (camera barcode scanner, ESC/POS LAN/Bluetooth sockets, haptics, local + remote notifications).
  ```bash
  npm --prefix mobile run eas:build:dev
  ```
- **Internal Preview (`preview`)**: Installable Android APK & internal iOS build for QA testing on POS tablets and phones.
  ```bash
  npm --prefix mobile run eas:build:preview
  ```
- **Production (`production`)**: Play Store AAB & App Store IPA with `autoIncrement: true`.
  ```bash
  npm --prefix mobile run eas:build:prod
  ```
- **Over-The-Air JS Updates (`eas update`)**:
  ```bash
  npm --prefix mobile run eas:update:preview -- --message "Hotfix"
  npm --prefix mobile run eas:update:prod -- --message "Release update"
  ```

## 4. Push Notifications Credentials (Expo Push API)
1. Android uses Firebase Cloud Messaging (FCM v1). Upload your Firebase service account key with `eas credentials`.
2. iOS uses APNs (`UIBackgroundModes: ["remote-notification"]`). Let EAS generate/manage the Apple Push Key during `eas build`.
3. Optionally configure `EXPO_ACCESS_TOKEN` in the Next.js backend environment if Enhanced Push Security is enabled in your Expo dashboard.
4. Device push token sync runs automatically for Synced Cloud sessions (`POST /api/mobile/v1/notifications/push-token`), unregisters on logout (`POST /api/mobile/v1/auth/logout`), configures Android notification channels (`default`, `alerts`), and supports deep-linking when tapping low-stock, security, or message alerts.

## 5. ESC/POS Thermal Receipt Printing & Cash Drawer
- Configure **Thermal Printer Hardware (ESC/POS)** under **Settings -> Business & Receipt Setup**:
  - **System Print / AirPrint**: Renders formatted HTML (`58mm`, `80mm`, or `A4`) via OS print dialog (always available, including web/Expo Go).
  - **LAN / Wi-Fi TCP (Port 9100)**: Streams raw ESC/POS byte commands (`58mm` 32-col or `80mm` 48-col) directly to network thermal printers over TCP socket (`react-native-tcp-socket` in EAS Dev Client / Production builds).
  - **Bluetooth Thermal**: Scans paired Bluetooth printers and streams raw ESC/POS bytes via Bluetooth serial (`react-native-bluetooth-classic` in EAS builds).
  - Supports **Auto-Cut Paper** (`GS V 66 0`) and **Open Cash Drawer Pulse** (`ESC p 0 25 250`), plus **Send Test Print** calibration and one-tap **Fallback to OS Print / AirPrint** on `/sales/[id]`.

## 6. Bluetooth / USB HID Barcode Scanner Mode
- Available on **New Sale (`/sales/new`)** and **Inventory (`/(tabs)/inventory`)** via the **HID** toggle button next to the barcode camera icon.
- Keeps a hidden keyboard-wedge capture input active (`showSoftInputOnFocus={false}` so the on-screen keyboard does not pop up), parses high-speed scanner bursts with or without CR/LF suffixes, commits barcodes into the POS cart or opens matching SKU details, and triggers tactile haptics.

## 7. GitHub Lockdown & CI/CD Workflows
- `.github/workflows/ci.yml`: Runs with `permissions: { contents: read }`, executes web/backend TypeScript check, ESLint, Vitest test suite (`tests/*.test.ts`), Production Ops preflight (`npm run ops:check`), EAS secret hygiene (`npm run ops:verify-eas`), and mobile TypeScript + Expo config validation on every push and PR to `main`.
- `.github/workflows/mobile-release.yml`: Validates mobile configuration on push/PR/tags (`mobile-v*`), restricts production `workflow_dispatch` builds/updates strictly to `main` via GitHub `environment: production` gates, validates remote EAS environment secrets (`verify-eas-secrets.mjs --eas-cli`), and triggers **EAS Build** / **EAS Update** using `EXPO_TOKEN`.
- `.github/workflows/eod-report-cron.yml`: Uses zero repo permissions (`permissions: {}`), fails fast if `CRON_SECRET` is missing, and dispatches scheduled EOD reports.
- `.github/dependabot.yml`: Weekly automated security & dependency updates for `/`, `/mobile`, and `github-actions`.
- **Recommended GitHub Repository Rules (`Settings -> Branches` & `Settings -> Environments`)**:
  1. Protect `main`: require pull request reviews, dismiss stale approvals, and require passing `Web Typecheck, Lint & Vitest Suite` and `Mobile Typecheck & Expo Config Check` status checks.
  2. Configure GitHub Actions Secrets: `EXPO_TOKEN` (Expo access token for EAS builds/OTA) and `CRON_SECRET` (matching backend EOD cron bearer secret).
  3. Create GitHub Environments (`development`, `preview`, `production`) and require reviewer approval + `main`-branch deployment policy on `production`.

## 8. EAS Environment Secrets & Production Ops
- **EAS Environment Variables** (`development`, `preview`, `production` in `mobile/eas.json`):
  1. `EXPO_PUBLIC_API_BASE_URL` — Public HTTPS backend URL for `preview` and `production` mobile builds.
  2. `GOOGLE_SERVICES_JSON` (file secret) — Android FCM v1 credentials (never commit `mobile/google-services.json`).
  3. Verify from CLI after `eas login`:
     ```bash
     npm run ops:verify-eas -- --eas-cli --profile production --strict
     ```
- **Preflight Gate**: Run `npm run ops:check` locally (advisory) or `npm run ops:check -- --strict` in deployment pipelines to verify secrets (`JWT_SECRET`, `CRON_SECRET`, `SUPER_ADMIN_PASSWORD`, `ENCRYPTION_KEY`, `EXPO_ACCESS_TOKEN`), Turso/libSQL auth tokens, writable media storage (`public/images`), store PNG assets, and EAS project binding (`mobile/app.config.ts`).
- **Super Admin Ops Console (`/super-admin/ops`)**: Inspect live database latency, read-only environment/secret guardrails, Expo EAS project & bundle binding (`EXPO_PUBLIC_EAS_PROJECT_ID`, `EXPO_OWNER`, `EXPO_ACCESS_TOKEN`), cloud endpoint health probing, bound mobile push devices (with immediate revoke controls), and scheduled `/api/cron/eod-report` execution locks.
- **Health Endpoints**: `GET /api/health` and `GET /api/mobile/v1/health` execute live database pings (`200 healthy` / `503 degraded`) for load balancers and Cloud Run readiness checks.

