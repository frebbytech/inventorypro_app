import { NextResponse } from "next/server";
import { readLocalImage } from "@/lib/local-images";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ folder: string; fileName: string }> },
) {
  const { folder, fileName } = await params;
  const file = await readLocalImage(folder, fileName);
  if (!file) return NextResponse.json({ error: "File not found." }, { status: 404 });
  return new NextResponse(new Uint8Array(file.image), {
    headers: {
      "Content-Type": `image/${file.extension === "jpg" ? "jpeg" : file.extension}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
