import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** The parts of expo-sqlite the phone app uses, on real SQLite files. */
export const defaultDatabaseDirectory = mkdtempSync(path.join(tmpdir(), "phone-"));
process.on("exit", () => rmSync(defaultDatabaseDirectory, { recursive: true, force: true }));

/**
 * Stands in for SQLCipher. Node's SQLite cannot encrypt, so this only remembers which
 * key each file was made with, and refuses to read it with another key or without one.
 */
export const cipher = {
  enabled: false,
  keys: new Map<string, string>(),
  failExport: false,
};

const fileOf = (name: string) => path.join(defaultDatabaseDirectory, name);
const databases = new Map<string, DatabaseSync>();

export const databaseExists = (name: string) => existsSync(fileOf(name));

function connection(name: string): DatabaseSync {
  let database = databases.get(name);
  if (!database) {
    database = new DatabaseSync(fileOf(name), { enableForeignKeyConstraints: false });
    databases.set(name, database);
  }
  return database;
}

function exportTo(database: DatabaseSync, schema: string): void {
  if (cipher.failExport) throw new Error("database or disk is full");
  const objects = database
    .prepare("SELECT type, name, sql FROM main.sqlite_master WHERE sql IS NOT NULL")
    .all() as { type: string; name: string; sql: string }[];
  for (const { type, name, sql } of objects.filter((o) => !o.name.startsWith("sqlite_"))) {
    database.exec(sql.replace(/^CREATE (UNIQUE )?(TABLE|INDEX) /i, `CREATE $1$2 ${schema}.`));
    if (type === "table") {
      database.exec(`INSERT INTO ${schema}."${name}" SELECT * FROM main."${name}"`);
    }
  }
}

export function openDatabaseSync(name: string) {
  let key = "";
  function execute(sql: string, params: SQLInputValue[], asArrays: boolean) {
    if ((cipher.keys.get(name) ?? "") !== key) throw new Error("file is not a database");
    const none = { changes: 0, lastInsertRowId: 0, getAllSync: () => [], getFirstSync: () => null };
    if (/^PRAGMA cipher_version/.test(sql)) {
      return cipher.enabled
        ? { ...none, getFirstSync: () => ({ cipher_version: "4" }) }
        : none;
    }
    const target = /sqlcipher_export\('(\w+)'\)/.exec(sql)?.[1];
    if (target) {
      exportTo(connection(name), target);
      return none;
    }
    const statement = connection(name).prepare(sql);
    if (statement.columns().length === 0) {
      const { changes, lastInsertRowid } = statement.run(...params);
      return {
        ...none,
        changes: Number(changes),
        lastInsertRowId: Number(lastInsertRowid),
      };
    }
    statement.setReturnArrays(asArrays);
    const rows = statement.all(...params);
    return { ...none, getAllSync: () => rows, getFirstSync: () => rows[0] ?? null };
  }

  return {
    execSync: (sql: string) => {
      const pragmaKey = /^PRAGMA key = "(.+)";$/.exec(sql)?.[1];
      if (pragmaKey) {
        key = pragmaKey;
        if (!databaseExists(name)) cipher.keys.set(name, key);
        return;
      }
      const attach = /^(ATTACH DATABASE '(.+)' AS \w+) KEY "(.+)";$/.exec(sql);
      if (attach) {
        cipher.keys.set(path.basename(attach[2]), attach[3]);
        connection(name).exec(attach[1]);
        return;
      }
      if ((cipher.keys.get(name) ?? "") !== key) throw new Error("file is not a database");
      connection(name).exec(sql);
    },
    getAllSync: (sql: string) => execute(sql, [], false).getAllSync(),
    getFirstSync: (sql: string) => execute(sql, [], false).getFirstSync(),
    prepareSync: (sql: string) => ({
      executeSync: (params: SQLInputValue[]) => execute(sql, params, false),
      executeForRawResultSync: (params: SQLInputValue[]) => execute(sql, params, true),
    }),
    closeSync: () => {
      databases.get(name)?.close();
      databases.delete(name);
    },
    closeAsync: async () => {},
  };
}

export function deleteDatabaseSync(name: string): void {
  if (!databaseExists(name)) throw new Error(`Database '${name}' not found`);
  databases.get(name)?.close();
  databases.delete(name);
  cipher.keys.delete(name);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(fileOf(name) + suffix, { force: true });
}

export async function deleteDatabaseAsync(name: string): Promise<void> {
  if (databaseExists(name)) deleteDatabaseSync(name);
}

export const addDatabaseChangeListener = () => ({ remove: () => {} });
