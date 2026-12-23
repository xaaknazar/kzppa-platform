import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth";
import { archiveFileFor } from "@/server/services/archive";
import { fileResponse } from "@/server/storage";
import { db } from "@/db/client";
import { audit } from "@/server/audit";

/** Файл архивного обращения: только председатель. Недоступный файл неотличим от несуществующего. */
export async function GET(req: Request, { params }: { params: Promise<{ fileId: string }> }) {
  const u = await getSessionUser();
  if (!u) return new NextResponse("Требуется вход", { status: 401 });
  const { fileId } = await params;
  const f = await archiveFileFor(u, fileId);
  if (!f) return new NextResponse("Не найдено", { status: 404 });
  await db.transaction((tx) =>
    audit(tx, { orgId: u.orgId, actor: { id: u.id, type: "user", label: u.fullName }, action: "archive.file.download", objectType: "archive_file", objectId: f.id }),
  );
  return fileResponse(req, f.blobId, f.sha256, f.filename);
}
