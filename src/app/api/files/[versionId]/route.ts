import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth";
import { canDownloadVersion } from "@/server/queries";
import { fileResponse } from "@/server/storage";
import { db } from "@/db/client";
import { audit } from "@/server/audit";

/**
 * Скачивание файла версии: права проверяются независимо от знания ID (SEC-03, AT-09).
 * Ответ для недоступного объекта не отличается от несуществующего (SEC-05).
 */
export async function GET(req: Request, { params }: { params: Promise<{ versionId: string }> }) {
  const u = await getSessionUser();
  if (!u) return new NextResponse("Требуется вход", { status: 401 });
  const { versionId } = await params;
  const r = await canDownloadVersion(u, versionId);
  if (!r || !r.v.blobId) return new NextResponse("Не найдено", { status: 404 });
  // Перемотка видео — это много запросов Range; в журнал пишется только начало просмотра.
  if (r.d.confidential && /^(bytes=0-.*)?$/.test(req.headers.get("range") ?? "")) {
    await db.transaction((tx) => audit(tx, { orgId: u.orgId, actor: { id: u.id, type: "user", label: u.fullName }, action: "document.download", objectType: "document_version", objectId: versionId, caseId: r.d.caseId }));
  }
  return fileResponse(req, r.v.blobId, r.v.sha256, r.v.filename ?? "document");
}
