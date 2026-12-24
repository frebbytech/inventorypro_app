import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFirstStore } from "@/actions/first-store";
import { GET as getFile } from "@/app/api/files/[folder]/[fileName]/route";
import db from "@/db/knex";
import { backUpDesktopDatabase } from "@/lib/desktop-backup";
import { needsFirstStore } from "@/lib/first-store";
import { saveLocalImage } from "@/lib/local-images";
import { openStore } from "./helpers/store";

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(folder, { recursive: true });
});

describe("setting up the first store", () => {
  const input = {
    storeName: "Second Shop",
    username: "stranger",
    email: "stranger@example.com",
    password: "a-long-password-1",
  };

  it("is never possible on the hosted server", async () => {
    await openStore();
    const before = await db("users").count({ total: "*" }).first();
    expect(await needsFirstStore()).toBe(false);
    expect((await createFirstStore(input)).success).toBe(false);
    expect(await db("users").count({ total: "*" }).first()).toEqual(before);
  });

  it("is not possible in a desktop app that already has a store", async () => {
    vi.stubEnv("INVENTORYPRO_RUNTIME", "desktop");
    await openStore();
    expect(await needsFirstStore()).toBe(false);
    expect((await createFirstStore(input)).success).toBe(false);
  });
});

describe("the daily copy of the database", () => {
  it("is made once a day, and old copies go", async () => {
    vi.stubEnv("INVENTORYPRO_BACKUP_DIR", folder);
    await openStore();
    fs.writeFileSync(path.join(folder, "my own notes.txt"), "keep");
    for (let day = 1; day <= 16; day++) {
      await backUpDesktopDatabase(new Date(Date.UTC(2026, 0, day, 8)));
    }
    await backUpDesktopDatabase(new Date(Date.UTC(2026, 0, 16, 20)));

    const copies = fs.readdirSync(folder).filter((name) => name.endsWith(".db"));
    expect(copies).toHaveLength(14);
    expect(copies.sort()[0]).toBe("inventory-2026-01-03.db");
    expect(fs.existsSync(path.join(folder, "my own notes.txt"))).toBe(true);
    const header = fs.readFileSync(path.join(folder, copies[0])).subarray(0, 15).toString();
    expect(header).toBe("SQLite format 3");
  });
});

describe("pictures on this computer", () => {
  const get = (name: string, imageFolder = "products") =>
    getFile(new Request("http://localhost/"), {
      params: Promise.resolve({ folder: imageFolder, fileName: name }),
    });

  it("can be read back, and nothing else can", async () => {
    vi.stubEnv("INVENTORYPRO_IMAGES_DIR", path.join(folder, "images"));
    fs.writeFileSync(path.join(folder, "secret.png"), "secret");
    const saved = await saveLocalImage("products", "milk.png", Buffer.from("picture"));
    expect(saved.downloadURL).toBe("/api/files/products/milk.png");

    expect(await (await get("milk.png")).text()).toBe("picture");
    expect((await get("../../secret.png")).status).toBe(404);
    expect((await get("secret.png", "..")).status).toBe(404);
    expect((await get("other.png")).status).toBe(404);
  });
});
