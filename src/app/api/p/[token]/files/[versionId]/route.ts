import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resolveVoteToken } from "@/server/vote-token";
import { readBlob } from "@/server/storage";

export const dynamic = "force-dynamic";

/**
 * Файл комплекта голосования по персональной ссылке: доступны только проект и материалы,
 * зафиксированные при открытии этого цикла (frozenManifest). Остальное — «Не найдено».
 */
export async function GET(req: Request, { params }: { params: Promise<{ token: string; versionId: string }> }) {
  const { token, versionId } = await params;
  const notFound = () => new NextResponse("Не найдено", { status: 404 });
  const r = await resolveVoteToken(token);
  if (!r) return notFound();
  const cycle = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, r.inv.cycleId) });
  const manifest = cycle?.frozenManifest as { draft: { versionId: string }; materials: string[] } | null;
  if (!manifest || (manifest.draft.versionId !== versionId && !manifest.materials.includes(versionId))) return notFound();
  const v = await db.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, versionId) });
  if (!v || !v.blobId || v.organizationId !== r.inv.organizationId) return notFound();
  const b = await readBlob(v.blobId);
  if (b.sha256 !== v.sha256) return new NextResponse("Целостность файла нарушена: хеш не совпал.", { status: 409 });
  const inline = new URL(req.url).searchParams.get("inline") === "1";
  const name = v.filename ?? "document";
  return new NextResponse(b.bytes as BodyInit, {
    headers: {
      "content-type": b.mimeType ?? "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
