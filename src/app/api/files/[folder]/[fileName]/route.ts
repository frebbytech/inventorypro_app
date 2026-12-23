import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const PRODUCT_IMAGES = path.join(process.cwd(), "public", "images", "products");
const FILE_NAME = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/;
const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ folder: string; fileName: string }> },
) {
  const { folder, fileName } = await params;
  const extension = FILE_NAME.exec(fileName)?.[1];
  const notFound = () =>
    NextResponse.json({ error: "File not found." }, { status: 404 });

  // The name pattern allows no slashes or extra dots, so a request cannot leave the folder.
  if (folder !== "products" || !extension) return notFound();

  try {
    const file = await readFile(path.join(PRODUCT_IMAGES, fileName));
    return new NextResponse(file, {
      headers: {
        "Content-Type": CONTENT_TYPES[extension],
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return notFound();
  }
}
