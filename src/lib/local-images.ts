import "server-only";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const FOLDERS = [
  "products",
  "categories",
  "users",
  "inventories",
  "customers",
  "employees",
  "suppliers",
  "company",
];
// No slashes or extra dots, so a request cannot leave the folder.
const FILE_NAME = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/;

/** Pictures on this computer: for development, and in the desktop app's own data folder. */
export function getImagesDir(): string {
  return process.env.INVENTORYPRO_IMAGES_DIR || path.join(process.cwd(), "public", "images");
}

export function isImageFolder(folder: string): boolean {
  return FOLDERS.includes(folder);
}

export async function saveLocalImage(
  folder: string,
  fileName: string,
  image: Buffer,
): Promise<{ downloadURL: string; fullPath: string }> {
  const directory = path.join(getImagesDir(), folder);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, fileName), image);
  // Next.js serves only the public files that it had at the start, so these have their own route.
  return {
    downloadURL: `/api/files/${folder}/${fileName}`,
    fullPath: `public/images/${folder}/${fileName}`,
  };
}

/** Null when there is no such picture. */
export async function readLocalImage(
  folder: string,
  fileName: string,
): Promise<{ image: Buffer; extension: string } | null> {
  const extension = FILE_NAME.exec(fileName)?.[1];
  if (!isImageFolder(folder) || !extension) return null;
  try {
    return { image: await readFile(path.join(getImagesDir(), folder, fileName)), extension };
  } catch {
    return null;
  }
}
