import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resolveVoteToken } from "@/server/vote-token";
import { fileResponse } from "@/server/storage";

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
  return fileResponse(req, v.blobId, v.sha256, v.filename ?? "document", { "referrer-policy": "no-referrer" });
}
