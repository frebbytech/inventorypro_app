# Inventory Pro for Windows

The desktop app is the website's own server and pages, running on one computer. It works
without internet and shares nothing with the online store or the phones.

- **Data:** `%APPDATA%\InventoryPro` holds the database (`inventory_pro.db`), product photos,
  the log file (`app.log`) and a daily copy of the database in `backups` (the last 14 days).
  Removing or updating the app keeps this folder. Copy it to another place regularly: nobody
  can recover it if the computer is lost.
- **Restore a copy:** close the app, replace `inventory_pro.db` with a file from `backups`,
  delete `inventory_pro.db-wal` and `inventory_pro.db-shm` if they exist, and open the app.

## Try it on your computer

```bash
npm run dev:desktop      # with live changes
npm run package          # makes dist/InventoryPro-Setup-<version>.exe, on Windows
npm run test:desktop     # sets up a store, sells, refunds and restarts, in the packaged app
```

## Publish a new version

1. Raise `version` in `package.json` and merge it.
2. On GitHub, run the workflow **Desktop App** on `main`. It builds the installer, installs it
   on a clean Windows computer, tests it and makes a draft release.
3. Install the draft yourself, then publish it. Installed apps offer the update.

The releases must stay public, because installed apps look for updates there.

**Signing:** without a certificate, Windows SmartScreen warns people who install the app. Buy a
code signing certificate and save it as the repository secrets `WINDOWS_CSC_LINK` (the `.pfx`
file as base64) and `WINDOWS_CSC_KEY_PASSWORD`. Most new certificates cannot be exported to a file.
For one of those, sign with the provider's cloud service instead (`win.azureSignOptions` or
`win.signtoolOptions` in `electron-builder.yml`).
