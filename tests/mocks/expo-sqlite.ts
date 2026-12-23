import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** The parts of expo-sqlite the phone app uses, on a real SQLite database in memory. */
const databases = new Map<string, DatabaseSync>();

function execute(sql: string, params: SQLInputValue[], asArrays: boolean) {
  const statement = current().prepare(sql);
  if (statement.columns().length === 0) {
    const { changes, lastInsertRowid } = statement.run(...params);
    return {
      changes: Number(changes),
      lastInsertRowId: Number(lastInsertRowid),
      getAllSync: () => [],
      getFirstSync: () => null,
    };
  }
  statement.setReturnArrays(asArrays);
  const rows = statement.all(...params);
  return {
    changes: 0,
    lastInsertRowId: 0,
    getAllSync: () => rows,
    getFirstSync: () => rows[0] ?? null,
  };
}

let currentName = "";
function current(): DatabaseSync {
  let database = databases.get(currentName);
  if (!database) {
    database = new DatabaseSync(":memory:");
    databases.set(currentName, database);
  }
  return database;
}

export function openDatabaseSync(name: string) {
  currentName = name;
  return {
    execSync: (sql: string) => current().exec(sql),
    getAllSync: (sql: string) => execute(sql, [], false).getAllSync(),
    getFirstSync: (sql: string) => execute(sql, [], false).getFirstSync(),
    prepareSync: (sql: string) => ({
      executeSync: (params: SQLInputValue[]) => execute(sql, params, false),
      executeForRawResultSync: (params: SQLInputValue[]) =>
        execute(sql, params, true),
    }),
    closeSync: () => {},
    closeAsync: async () => {},
  };
}

export async function deleteDatabaseAsync(name: string): Promise<void> {
  databases.get(name)?.close();
  databases.delete(name);
}

export const addDatabaseChangeListener = () => ({ remove: () => {} });
