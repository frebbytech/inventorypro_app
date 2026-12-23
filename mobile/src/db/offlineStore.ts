import { eq, inArray, notInArray, sql } from "drizzle-orm";
import type { ExpoSqliteDrizzleDb } from "./client";
import { generateId, hashPassword } from "./crypto";
import {
  saleItems,
  sales,
  settings,
  supplierTransactions,
  syncMeta,
  users,
  userSessions,
} from "./schema";
import { MIN_PASSWORD_LENGTH } from "@/utils/passwordPolicy";

/** Stands in for the password of an account that cannot sign in on the phone itself. */
export const CLOUD_ACCOUNT_PASSWORD = "synced-cloud-account";
const DISABLED_ACCOUNT_PASSWORD = "disabled-account";
const NO_LOCAL_PASSWORD = [CLOUD_ACCOUNT_PASSWORD, DISABLED_ACCOUNT_PASSWORD];

export interface CreateOfflineStoreInput {
  storeName: string;
  fullName: string;
  username: string;
  password: string;
}

/** The account still has a password that every copy of the app once shared. */
export class PasswordResetRequiredError extends Error {
  constructor() {
    super("Choose a new password to keep using this account.");
    this.name = "PasswordResetRequiredError";
  }
}

/** Remove the store data from this phone. Changes waiting to be uploaded stay. */
export const CLEAR_STORE_DATA_SQL = `
  DELETE FROM sale_items;
  DELETE FROM sales;
  DELETE FROM inventory;
  DELETE FROM products;
  DELETE FROM product_categories;
  DELETE FROM customers;
  DELETE FROM supplier_transactions;
  DELETE FROM suppliers;
  DELETE FROM notifications;
  DELETE FROM broadcast_messages;
  DELETE FROM audit_logs;
  DELETE FROM user_sessions;
  DELETE FROM settings;
  DELETE FROM sync_meta;
  DELETE FROM users;
`;

function clearStoreData(db: Pick<ExpoSqliteDrizzleDb, "run">): void {
  for (const statement of CLEAR_STORE_DATA_SQL.split(";")) {
    if (statement.trim()) db.run(sql.raw(statement));
  }
}

/** True when nobody can sign in offline yet, so that the first person may create the store. */
export function needsOfflineSetup(db: ExpoSqliteDrizzleDb): boolean {
  const account = db
    .select({ id: users.id })
    .from(users)
    .where(notInArray(users.passwordHash, NO_LOCAL_PASSWORD))
    .limit(1)
    .get();
  return !account;
}

/**
 * Create an empty store on this phone with its owner's account. It replaces the
 * downloaded copy of a cloud store, which nobody can open offline.
 */
export async function createOfflineStore(
  db: ExpoSqliteDrizzleDb,
  input: CreateOfflineStoreInput,
): Promise<void> {
  const storeName = input.storeName.trim();
  const [firstname, ...otherNames] = input.fullName.trim().split(/\s+/);
  const username = input.username.trim().toLowerCase();
  if (storeName.length < 2) {
    throw new Error("Store name must be at least 2 characters.");
  }
  if (!firstname) {
    throw new Error("Enter your name.");
  }
  if (!/^[a-z0-9._-]{3,}$/.test(username)) {
    throw new Error(
      "Username must be at least 3 characters: letters, numbers, dots, underscores, or hyphens.",
    );
  }
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const passwordHash = await hashPassword(input.password);

  if (!needsOfflineSetup(db)) {
    throw new Error("This phone already has an offline store. Sign in to open it.");
  }
  db.transaction((tx) => {
    clearStoreData(tx);
    const ownerId = generateId("user");
    tx.insert(users)
      .values({
        id: ownerId,
        username,
        email: `${username}@local`,
        passwordHash,
        firstname,
        lastname: otherNames.join(" "),
        role: "admin",
      })
      .run();
    tx.insert(settings)
      .values({
        id: generateId("settings"),
        userId: ownerId,
        businessName: storeName,
        businessAddress: "",
        businessPhone: "",
        businessEmail: "",
        taxRate: 0,
      })
      .run();
  });
}

const resetKey = (userId: string) => `password_reset_required:${userId}`;

export function isPasswordResetRequired(
  db: ExpoSqliteDrizzleDb,
  userId: string,
): boolean {
  return Boolean(
    db.select().from(syncMeta).where(eq(syncMeta.key, resetKey(userId))).get(),
  );
}

export async function replaceSharedPassword(
  db: ExpoSqliteDrizzleDb,
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (newPassword === currentPassword) {
    throw new Error("New password must be different from your current password.");
  }
  const passwordHash = await hashPassword(newPassword);
  db.transaction((tx) => {
    tx.update(users)
      .set({ passwordHash, updatedAt: new Date().toISOString() })
      .where(eq(users.id, userId))
      .run();
    tx.delete(syncMeta).where(eq(syncMeta.key, resetKey(userId))).run();
  });
}

const SAMPLE_USER_IDS = ["user-admin-001", "user-staff-002"];
const SAMPLE_SALE_IDS = [1030, 1037, 1038, 1039, 1040, 1041, 1042].map(
  (number) => `sale-${number}`,
);
const SAMPLE_DELIVERY_IDS = ["stx-001", "stx-002"];
const SAMPLES_RETIRED_KEY = "sample_store_retired";

/** Records that a person made have a random ID. The sample records had short, fixed ones. */
function hasOwnRecords(db: ExpoSqliteDrizzleDb): boolean {
  const ownId = "%-________-____-____-____-____________";
  const tables = [
    "users",
    "products",
    "product_categories",
    "customers",
    "suppliers",
    "supplier_transactions",
    "sales",
    "inventory",
  ];
  const checks = tables.map(
    (table) => sql`EXISTS (SELECT 1 FROM ${sql.identifier(table)} WHERE id LIKE ${ownId})`,
  );
  // Also covers edits to the sample records and settings.
  checks.push(
    sql`EXISTS (SELECT 1 FROM audit_logs WHERE action NOT IN ('login', 'logout'))`,
  );
  const row = db.get<{ found: number } | [number]>(
    sql`SELECT (${sql.join(checks, sql` OR `)}) AS found`,
  );
  return Boolean(Array.isArray(row) ? row[0] : row?.found);
}

/**
 * Earlier versions started every phone with a sample store and two accounts whose
 * passwords were the same everywhere. A store that nobody used is removed. In a store
 * that is in use, the sample sales go, and the accounts have to get a new password.
 */
export function retireSampleStore(db: ExpoSqliteDrizzleDb): void {
  const sampleUsers = db
    .select({ id: users.id, lastLoginAt: users.lastLoginAt })
    .from(users)
    .where(inArray(users.id, SAMPLE_USER_IDS))
    .all();
  const isRetired = db
    .select()
    .from(syncMeta)
    .where(eq(syncMeta.key, SAMPLES_RETIRED_KEY))
    .get();
  if (sampleUsers.length === 0 || isRetired) return;

  if (!hasOwnRecords(db)) {
    db.transaction((tx) => clearStoreData(tx));
    return;
  }

  db.transaction((tx) => {
    tx.delete(saleItems).where(inArray(saleItems.salesId, SAMPLE_SALE_IDS)).run();
    tx.delete(sales).where(inArray(sales.id, SAMPLE_SALE_IDS)).run();
    tx.delete(supplierTransactions)
      .where(inArray(supplierTransactions.id, SAMPLE_DELIVERY_IDS))
      .run();
    tx.delete(userSessions).where(inArray(userSessions.userId, SAMPLE_USER_IDS)).run();
    for (const user of sampleUsers) {
      if (user.lastLoginAt) {
        tx.insert(syncMeta).values({ key: resetKey(user.id), value: "1" }).run();
      } else {
        tx.update(users)
          .set({ passwordHash: DISABLED_ACCOUNT_PASSWORD })
          .where(eq(users.id, user.id))
          .run();
      }
    }
    tx.insert(syncMeta).values({ key: SAMPLES_RETIRED_KEY, value: "1" }).run();
  });
}
