import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth";
import { archiveFileFor } from "@/server/services/archive";
import { readBlob } from "@/server/storage";
import { db } from "@/db/client";
import { audit } from "@/server/audit";

/** Файл архивного обращения: только председатель. Недоступный файл неотличим от несуществующего. */
export async function GET(req: Request, { params }: { params: Promise<{ fileId: string }> }) {
  const u = await getSessionUser();
  if (!u) return new NextResponse("Требуется вход", { status: 401 });
  const { fileId } = await params;
  const f = await archiveFileFor(u, fileId);
  if (!f) return new NextResponse("Не найдено", { status: 404 });
  const b = await readBlob(f.blobId);
  if (b.sha256 !== f.sha256) return new NextResponse("Целостность файла нарушена: хеш не совпал. Обратитесь к администратору.", { status: 409 });
  await db.transaction((tx) =>
    audit(tx, { orgId: u.orgId, actor: { id: u.id, type: "user", label: u.fullName }, action: "archive.file.download", objectType: "archive_file", objectId: f.id }),
  );
  const inline = new URL(req.url).searchParams.get("inline") === "1";
  return new NextResponse(b.bytes as BodyInit, {
    headers: {
      "content-type": b.mimeType ?? "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
