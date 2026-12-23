import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { can } from "@/domain/acl";
import { detectLanguage } from "@/domain/language";
import { fileExt, materialError, materialMime, MATERIAL_PART_BYTES, partCount } from "@/domain/materials";
import { audit } from "../audit";
import type { SessionUser } from "../auth";
import { CommandError, runCommand } from "../command";
import { finishParts, putPart } from "../storage";

/**
 * Внешние материалы к существующему делу: файл из личной почты, мессенджера, облака, аудио и видео.
 * Файл идёт частями, затем сверяется по размеру и получает SHA-256. Состав материалов идущего
 * голосования не меняется: он зафиксирован при открытии.
 */

const prefixOf = (orgId: string, uploadId: string) => `${orgId}/parts/${uploadId}`;

export async function startMaterialUpload(user: SessionUser, input: { caseId: string; filename: string; size: number }) {
  return runCommand({ name: "material.upload_start", user, permission: { action: "case.attach", caseId: input.caseId } }, async ({ tx, orgId }) => {
    const filename = input.filename.replace(/[\u0000-\u001f\\/]/g, " ").trim().slice(-200);
    const err = materialError(filename, input.size);
    if (err) throw new CommandError(err);
    const kase = await tx.query.cases.findFirst({ where: and(eq(schema.cases.id, input.caseId), eq(schema.cases.organizationId, orgId)) });
    if (!kase) throw new CommandError("Дело не найдено");
    const [row] = await tx.insert(schema.materialUploads).values({ organizationId: orgId, caseId: kase.id, userId: user.id, filename, size: input.size, parts: partCount(input.size) }).returning();
    return { uploadId: row.id, parts: row.parts };
  });
}

/** Приём одной части. Возвращает текст ошибки или null. */
export async function acceptMaterialPart(user: SessionUser, uploadId: string, part: number, bytes: Uint8Array): Promise<string | null> {
  const row = await openUpload(user, uploadId);
  if (!row) return "Загрузка не найдена или уже завершена";
  if (!Number.isInteger(part) || part < 0 || part >= row.parts) return "Неверный номер части";
  if (bytes.byteLength !== Math.min(MATERIAL_PART_BYTES, row.size - part * MATERIAL_PART_BYTES)) return "Часть получена не полностью";
  await putPart(prefixOf(row.organizationId, row.id), part, bytes);
  return null;
}

async function openUpload(user: SessionUser, uploadId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return null;
  const row = await db.query.materialUploads.findFirst({
    where: and(eq(schema.materialUploads.id, uploadId), eq(schema.materialUploads.organizationId, user.orgId), eq(schema.materialUploads.userId, user.id), isNull(schema.materialUploads.finishedAt)),
  });
  return row && can(user.principal, "case.attach", { caseId: row.caseId }) ? row : null;
}

export async function finishMaterialUpload(user: SessionUser, input: { uploadId: string; category: "supplement" | "incoming_original" | "draft"; source: string }) {
  const up = await openUpload(user, input.uploadId);
  if (!up) return { ok: false as const, error: "Загрузка не найдена или уже завершена" };
  const source = input.source.trim();
  if (source.length < 3) return { ok: false as const, error: "Укажите, откуда получен файл" };
  const category = input.category === "incoming_original" || input.category === "draft" ? input.category : "supplement";
  if (category === "draft" && !/\.(docx|pdf)$/i.test(up.filename)) return { ok: false as const, error: "Проект заключения нужен в формате Word (DOCX) или PDF" };
  let blob;
  try {
    blob = await finishParts(user.orgId, prefixOf(up.organizationId, up.id), up.parts, MATERIAL_PART_BYTES, up.size, materialMime(up.filename)!);
  } catch (e) {
    console.error("material.finish", up.id, (e as Error).message);
    return { ok: false as const, error: "Файл сохранился не полностью. Загрузите его ещё раз." };
  }
  return runCommand({ name: "material.add", user, idempotencyKey: `material:${up.id}`, permission: { action: "case.attach", caseId: up.caseId } }, async ({ tx, actor, orgId }) => {
    const kase = (await tx.query.cases.findFirst({ where: eq(schema.cases.id, up.caseId) }))!;
    const cycle = kase.currentCycleId ? await tx.query.cycles.findFirst({ where: eq(schema.cycles.id, kase.currentCycleId) }) : null;
    if (category === "draft" && !["preparation", "preapproved"].includes(cycle?.state ?? "")) throw new CommandError("Проект можно приложить только до открытия голосования");
    const [dup] = await tx
      .select({ id: schema.documentVersions.id })
      .from(schema.documentVersions)
      .innerJoin(schema.documents, eq(schema.documents.id, schema.documentVersions.documentId))
      .where(and(eq(schema.documents.caseId, kase.id), eq(schema.documentVersions.sha256, blob.sha256)))
      .limit(1);
    if (dup) throw new CommandError(`Файл «${up.filename}» уже есть в этом деле`);
    const ext = fileExt(up.filename);
    const [doc] = await tx
      .insert(schema.documents)
      .values({ organizationId: orgId, caseId: kase.id, cycleId: kase.currentCycleId, category, title: up.filename, lang: detectLanguage(up.filename).lang ?? kase.lang, area: "executor_workspace", sourceNote: source })
      .returning();
    const [ver] = await tx
      .insert(schema.documentVersions)
      .values({ organizationId: orgId, documentId: doc.id, version: 1, state: category === "draft" ? "working" : "approved", blobId: blob.id, sha256: blob.sha256, size: blob.size, format: ext === "doc" ? "docx" : ext, filename: up.filename, authorId: user.id })
      .returning();
    await tx.update(schema.materialUploads).set({ finishedAt: new Date(), versionId: ver.id }).where(eq(schema.materialUploads.id, up.id));
    if (category === "draft") {
      // Как при поступлении проекта от исполнителя по почте: поручение выполнено, дело — на проверке председателя.
      const asg = await tx.query.assignments.findFirst({ where: and(eq(schema.assignments.caseId, kase.id), inArray(schema.assignments.state, ["sent", "receipt_confirmed", "in_work", "on_rework"])), orderBy: desc(schema.assignments.createdAt) });
      if (asg) await tx.update(schema.assignments).set({ state: "draft_submitted", version: asg.version + 1 }).where(eq(schema.assignments.id, asg.id));
      if (kase.state === "assigned") await tx.update(schema.cases).set({ state: "in_progress", updatedAt: new Date() }).where(eq(schema.cases.id, kase.id));
    }
    await audit(tx, { orgId, actor, action: "material.add", objectType: "document_version", objectId: ver.id, caseId: kase.id, basis: source, after: { filename: up.filename, size: blob.size, sha256: blob.sha256, category } });
    return { versionId: ver.id };
  });
}
