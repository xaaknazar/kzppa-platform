import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { parseArchiveFile } from "@/domain/archive";
import { importArchive } from "@/server/services/archive";
import { audit } from "@/server/audit";
import { putImmutable } from "@/server/storage";

/**
 * Разовый перенос архива 2026 года из прежней системы в раздел «Архив» (тот же importArchive,
 * что и «Администрирование → Перенос архива»), но с файлами заключений и протоколов с Диска.
 * Доступ — только по разовому ключу (в коде хранится лишь его SHA-256); без ключа — 404.
 * После переноса маршрут удаляется.
 */
export const maxDuration = 300;

const KEY_SHA256 = "07ebaa97b0354f7ba8f2056d743130721a8994988afc286faa413d3c581d8d10";
const sha = (s: string) => createHash("sha256").update(s).digest();
function allowed(req: Request) {
  const got = req.headers.get("x-import-key") ?? "";
  return got.length >= 32 && timingSafeEqual(sha(got), Buffer.from(KEY_SHA256, "hex"));
}

type Src = { driveId?: string; base64?: string };

function sniff(bytes: Uint8Array): { bytes: Uint8Array; mime: string } | null {
  if (bytes.byteLength < 8) return null;
  const head = String.fromCharCode(...bytes.slice(0, 5));
  if (head.startsWith("%PDF")) return { bytes, mime: "application/pdf" };
  if (head.startsWith("PK")) return { bytes, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  return null;
}

async function load(src: Src | undefined): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (!src) return null;
  if (src.base64) return sniff(Uint8Array.from(Buffer.from(src.base64, "base64")));
  if (!src.driveId || !/^[A-Za-z0-9_-]{20,80}$/.test(src.driveId)) return null;
  try {
    const r = await fetch(`https://drive.usercontent.google.com/download?id=${src.driveId}&export=download&confirm=t`, { redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(25_000) });
    return r.ok ? sniff(new Uint8Array(await r.arrayBuffer())) : null;
  } catch {
    return null;
  }
}

async function org() {
  const o = await db.query.organizations.findFirst({ orderBy: asc(schema.organizations.createdAt) });
  if (!o) throw new Error("Организация не найдена");
  return o;
}

export async function POST(req: Request) {
  if (!allowed(req)) return new NextResponse("Not found", { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    const o = await org();
    if (body?.mode === "status") {
      const cases = await db.select().from(schema.archiveCases).where(eq(schema.archiveCases.organizationId, o.id)).orderBy(asc(schema.archiveCases.year), asc(schema.archiveCases.number));
      const ids = cases.map((c) => c.id);
      const rounds = ids.length ? await db.select().from(schema.archiveRounds).where(inArray(schema.archiveRounds.archiveCaseId, ids)) : [];
      const files = ids.length ? await db.select({ caseId: schema.archiveFiles.archiveCaseId, kind: schema.archiveFiles.kind, title: schema.archiveFiles.title }).from(schema.archiveFiles).where(inArray(schema.archiveFiles.archiveCaseId, ids)) : [];
      const events = ids.length ? await db.select({ caseId: schema.archiveEvents.archiveCaseId }).from(schema.archiveEvents).where(inArray(schema.archiveEvents.archiveCaseId, ids)) : [];
      const live = await db.select({ year: schema.cases.year, number: schema.cases.number, rkaNumber: schema.cases.rkaNumber, applicant: schema.cases.applicant, state: schema.cases.state }).from(schema.cases).where(eq(schema.cases.organizationId, o.id));
      return NextResponse.json({
        archive: cases.map((c) => ({
          year: c.year,
          number: c.number,
          applicant: c.applicant,
          executor: c.executorName,
          executorMatched: !!c.executorId,
          importedBy: c.importedBy,
          rounds: rounds.filter((r) => r.archiveCaseId === c.id).map((r) => ({ no: r.roundNo, code: r.roundCode, tally: r.tally })),
          files: files.filter((f) => f.caseId === c.id).map((f) => `${f.kind}: ${f.title}`),
          events: events.filter((e) => e.caseId === c.id).length,
        })),
        liveCases: live,
      });
    }
    if (body?.mode === "dry" || body?.mode === "apply") {
      const parsed = parseArchiveFile(body.data);
      if (!parsed.ok || !parsed.data) return NextResponse.json({ ok: false, errors: parsed.errors, warnings: parsed.warnings });
      const sources = (body.sources ?? {}) as Record<string, Src>;
      const apply = body.mode === "apply";
      const report = await importArchive({
        orgId: o.id,
        data: parsed.data,
        apply,
        importedBy: "Перенос из реестра прежней системы",
        // При проверке файлы не скачиваются: отмечается лишь наличие источника.
        readFile: async (p) => (apply ? load(sources[p]) : sources[p] ? { bytes: new Uint8Array(0), mime: "application/octet-stream" } : null),
        only: Array.isArray(body.only) ? (body.only as number[]) : undefined,
      });
      return NextResponse.json({ ok: true, warnings: parsed.warnings, report });
    }
    if (body?.mode === "attach") {
      // Догрузка файла к уже перенесённому обращению.
      const { year, number, kind, title, filename, round, src } = body as { year: number; number: number; kind: string; title: string; filename: string; round?: number; src: Src };
      const kase = await db.query.archiveCases.findFirst({ where: and(eq(schema.archiveCases.organizationId, o.id), eq(schema.archiveCases.year, year), eq(schema.archiveCases.number, number)) });
      if (!kase) return NextResponse.json({ ok: false, error: "Обращение не найдено в архиве" });
      const f = await load(src);
      if (!f) return NextResponse.json({ ok: false, error: "Файл не получен" });
      const blob = await putImmutable(o.id, f.bytes, f.mime);
      const roundId = round ? (await db.query.archiveRounds.findFirst({ where: and(eq(schema.archiveRounds.archiveCaseId, kase.id), eq(schema.archiveRounds.roundNo, round)) }))?.id ?? null : null;
      const ext = f.mime === "application/pdf" ? "pdf" : "docx";
      const res = await db.transaction(async (tx) => {
        const rows = await tx
          .insert(schema.archiveFiles)
          .values({ organizationId: o.id, archiveCaseId: kase.id, roundId, kind, title, filename: `${filename}.${ext}`, blobId: blob.id, sha256: blob.sha256, size: blob.size, mimeType: f.mime })
          .onConflictDoNothing()
          .returning();
        if (rows.length) await audit(tx, { orgId: o.id, actor: { id: null, type: "service", label: "Перенос из реестра прежней системы" }, action: "archive.file", objectType: "archive_case", objectId: kase.id, after: { kind, title, sha256: blob.sha256 } });
        return rows.length ? "stored" : "already";
      });
      return NextResponse.json({ ok: true, state: res, size: blob.size });
    }
    return NextResponse.json({ error: "mode" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
