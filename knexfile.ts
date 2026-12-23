// import type { Knex } from "knex";
// import fs from "fs";
// import path from "path";

// const appData =
//   process.env.APPDATA ??
//   path.join(process.env.USERPROFILE ?? "", "AppData", "Roaming");

// const dataDir = path.join(appData, "InventoryPro");

// if (!fs.existsSync(dataDir)) {
//   fs.mkdirSync(dataDir, { recursive: true });
// }

// const dbPath = path.join(dataDir, "inventory_pro.db");

// const migrationDir =
//     process.env.NODE_ENV === "development"
//         ? path.join(process.cwd(), "electron", "migrations")
//         : path.join(process.resourcesPath ?? process.cwd(), "migrations"); 
// // const migrationDir = path.join(process.cwd(), "electron", "migrations");

// const config: Knex.Config = {
//   client: "sqlite3",
//   useNullAsDefault: true,
//   connection: {
//     filename: dbPath,

//   },

//   pool: {
//       min: 1,
//     max: 1, // Crucial for SQLite to prevent file-locking conflicts
//     acquireTimeoutMillis: 60000,
//     // Runs every time Knex opens a new connection to ensure stability
//     afterCreate: (conn: any, cb: (err: any, connection: any) => void) => {
//       conn.run("PRAGMA journal_mode=WAL;", (err: any) => {
//         if (err) return cb(err, conn);
//         conn.run("PRAGMA busy_timeout=5000;", (err2: any) => {
//           cb(err2, conn);
//         });
//       });
//     },
//   },

//   migrations: {
//     directory: migrationDir,
//   },
// };

// export default config;


import { Knex } from "knex";
import Client_Libsql from "@libsql/knex-libsql";
import { resolveDatabasePath } from "./src/db/database-url";

// Helper function to recursively find and convert Date objects to strings
const formatDates = (obj: any): any => {
  if (obj === null || obj === undefined) return obj;

  // Convert JS Date object to plain ISO string
  if (obj instanceof Date) return obj.toISOString();

  // If it's an array of database rows
  if (Array.isArray(obj)) return obj.map(formatDates);

  // If it's a single database row object
  if (typeof obj === "object") {
    return Object.fromEntries(
      Object.entries(obj).map(([key, val]) => [key, formatDates(val)]),
    );
  }

  return obj;
};

const resolvedFilename = resolveDatabasePath();
const isRemoteLibsql = /^(libsql|https?|wss?):\/\//i.test(resolvedFilename);

const config: Knex.Config = {
  client: Client_Libsql as any,
  connection: {
    filename: resolvedFilename,
  },
  useNullAsDefault: true,
  acquireConnectionTimeout: isRemoteLibsql ? 25000 : 15000,
  pool: isRemoteLibsql
    ? {
        min: 0,
        max: 10,
        acquireTimeoutMillis: 25000,
        createTimeoutMillis: 15000,
        idleTimeoutMillis: 20000,
        reapIntervalMillis: 2000,
        propagateCreateError: false,
      }
    : {
        min: 0,
        max: 1,
        acquireTimeoutMillis: 15000,
        idleTimeoutMillis: 15000,
        afterCreate: (conn: any, cb: (err: any, connection: any) => void) => {
          if (typeof conn?.run === "function") {
            conn.run("PRAGMA journal_mode=WAL;", () => {
              conn.run("PRAGMA busy_timeout=5000;", () => {
                cb(null, conn);
              });
            });
          } else {
            cb(null, conn);
          }
        },
      },
  postProcessResponse: (result: any) => {
    return formatDates(result);
  },
};

export default config;
