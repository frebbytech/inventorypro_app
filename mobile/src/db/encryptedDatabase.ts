import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import { Platform } from "react-native";

/** The unencrypted file of app versions before 1.1.0. */
const PLAIN_DATABASE_NAME = "inventory_pro.db";
const RECORD_KEY = "inventory_pro_database";

/** Kept in the phone's keychain, never in the database or a backup. */
interface DatabaseRecord {
  name: string;
  key: string;
}

let openedName = PLAIN_DATABASE_NAME;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readRecord(): DatabaseRecord | null {
  const saved = SecureStore.getItem(RECORD_KEY);
  return saved ? (JSON.parse(saved) as DatabaseRecord) : null;
}

function saveRecord(record: DatabaseRecord): void {
  try {
    SecureStore.setItem(RECORD_KEY, JSON.stringify(record), {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  } catch (error) {
    console.error("[db] Could not save the database key:", error);
  }
  // Only what the keychain holds now decides which file the next start opens.
  if (readRecord()?.key !== record.key) {
    throw new Error("The phone did not save the database key.");
  }
}

function openWithKey({ name, key }: DatabaseRecord): SQLite.SQLiteDatabase {
  const database = SQLite.openDatabaseSync(name);
  database.execSync(`PRAGMA key = "x'${key}'";`);
  // The key is only checked at the first read.
  database.getFirstSync("SELECT COUNT(*) AS total FROM sqlite_master;");
  openedName = name;
  return database;
}

function tableNames(database: SQLite.SQLiteDatabase): string[] {
  return database
    .getAllSync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%';",
    )
    .map(({ name }) => name);
}

/** Copy every table into a new encrypted file, and check that no row is missing. */
function copyEncrypted(plain: SQLite.SQLiteDatabase, target: DatabaseRecord): void {
  const directory = String(SQLite.defaultDatabaseDirectory).replace(/^file:\/\//, "");
  const path = `${directory}/${target.name}`.replace(/'/g, "''");
  plain.execSync(`ATTACH DATABASE '${path}' AS encrypted KEY "x'${target.key}'";`);
  try {
    plain.getFirstSync("SELECT sqlcipher_export('encrypted');");
    for (const table of tableNames(plain)) {
      const rows = plain.getFirstSync<{ old: number; copied: number }>(
        `SELECT (SELECT COUNT(*) FROM main."${table}") AS old,
                (SELECT COUNT(*) FROM encrypted."${table}") AS copied;`,
      );
      if (!rows || rows.old !== rows.copied) {
        throw new Error(`Not every row of ${table} was copied.`);
      }
    }
  } finally {
    plain.execSync("DETACH DATABASE encrypted;");
  }
}

function deleteIfPresent(name: string): void {
  try {
    SQLite.deleteDatabaseSync(name);
  } catch {
    // It throws when there is no such file.
  }
}

/**
 * Open the phone's database, encrypted with a random key from its keychain. The first
 * start after an update moves the old file over, and only deletes it once the copy is
 * complete and its key is saved, because it can hold sales that were not sent yet.
 *
 * A new key always comes with a new file name. When a keychain is lost, the file it
 * belonged to stays where it is instead of being overwritten.
 */
export function openLocalDatabase(): SQLite.SQLiteDatabase {
  if (Platform.OS === "web") return SQLite.openDatabaseSync(PLAIN_DATABASE_NAME);

  const record = readRecord();
  if (record) {
    const database = openWithKey(record);
    // Left over when the app was closed in the middle of the move.
    deleteIfPresent(PLAIN_DATABASE_NAME);
    return database;
  }

  const plain = SQLite.openDatabaseSync(PLAIN_DATABASE_NAME);
  if (!plain.getFirstSync("PRAGMA cipher_version;")) {
    console.warn("[db] This build has no SQLCipher, so the database is not encrypted.");
    return plain;
  }

  const target: DatabaseRecord = {
    name: `inventory_pro_${toHex(Crypto.getRandomBytes(6))}.db`,
    key: toHex(Crypto.getRandomBytes(32)),
  };
  try {
    if (tableNames(plain).length > 0) copyEncrypted(plain, target);
    saveRecord(target);
  } catch (error) {
    // Usually a full phone. Selling goes on, and the next start tries again.
    console.error("[db] Could not encrypt the database yet:", error);
    deleteIfPresent(target.name);
    return plain;
  }
  plain.closeSync();
  const database = openWithKey(target);
  deleteIfPresent(PLAIN_DATABASE_NAME);
  return database;
}

/** The file that is open now. */
export function getLocalDatabaseName(): string {
  return openedName;
}
