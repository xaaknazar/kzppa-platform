import "server-only";
import { and, eq } from "drizzle-orm";
import { schema } from "@/db/client";
import { detectLanguage } from "@/domain/language";
import { formatBase, normalizeRkaNumber } from "@/domain/numbering";
import { audit } from "../audit";
import { CommandError, runCommand } from "../command";
import { putImmutable } from "../storage";
import type { SessionUser } from "../auth";
import { nextCaseNumber } from "./cases";
import { validateManualFiles } from "@/domain/manual-case";

export { MANUAL_CASE_MAX_BYTES, validateManualFiles } from "@/domain/manual-case";

/**
 * Новое обращение без письма в почте комиссии (вкладка «Поручения»).
 * Нужна, когда письмо РКА пришло не на ящик комиссии (бумага, личная почта, мессенджер):
 * председатель или секретарь заводит дело вручную и сразу прикладывает файлы обращения.
 * Файлы попадают в рабочую область исполнителя так же, как вложения письма РКА.
 */

export interface ManualCaseInput {
  applicant: string;
  rkaNumber?: string | null;
  rkaDate?: string | null;
  receivedAt?: string | null;
  collegium?: string | null;
  summary?: string | null;
  lang?: "ru" | "kk" | null;
  files: { name: string; type: string; bytes: Uint8Array }[];
  idempotencyKey: string;
}

export async function registerManualCase(user: SessionUser, input: ManualCaseInput) {
  const fileError = validateManualFiles(input.files);
  if (fileError) return { ok: false as const, error: fileError };
  if (!input.applicant.trim()) return { ok: false as const, error: "Укажите заявителя (адвоката)" };
  if (input.rkaDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.rkaDate)) return { ok: false as const, error: "Дата письма РКА указана неверно" };
  if (input.receivedAt && !/^\d{4}-\d{2}-\d{2}$/.test(input.receivedAt)) return { ok: false as const, error: "Дата поступления указана неверно" };

  // Байты сохраняются до транзакции: запись в хранилище — внешний вызов, повтор с теми же байтами идемпотентен.
  const stored: { name: string; blobId: string; sha256: string; size: number }[] = [];
  if (input.files.length && (user.orgRoles.includes("chair") || user.orgRoles.includes("secretary"))) {
    for (const f of input.files) {
      const b = await putImmutable(user.orgId, f.bytes, f.type || "application/octet-stream");
      stored.push({ name: f.name, blobId: b.id, sha256: b.sha256, size: b.size });
    }
  }

  return runCommand({ name: "case.register_manual", user, idempotencyKey: input.idempotencyKey, permission: { action: "case.register" } }, async ({ tx, actor, orgId }) => {
    const received = input.receivedAt ? new Date(`${input.receivedAt}T12:00:00+05:00`) : new Date();
    const year = received.getFullYear();
    const number = await nextCaseNumber(tx, orgId, year);
    const lang = input.lang ?? detectLanguage(`${input.applicant}\n${input.summary ?? ""}`).lang;
    const chair = await tx.query.orgRoles.findFirst({ where: and(eq(schema.orgRoles.organizationId, orgId), eq(schema.orgRoles.role, "chair")) });
    const rkaNumber = input.rkaNumber?.trim() ? normalizeRkaNumber(input.rkaNumber) ?? input.rkaNumber.trim() : null;
    if (rkaNumber) {
      const dup = await tx.query.cases.findFirst({ where: and(eq(schema.cases.organizationId, orgId), eq(schema.cases.rkaNumber, rkaNumber)) });
      if (dup) throw new CommandError(`Письмо РКА № ${rkaNumber} уже зарегистрировано (дело №${formatBase(dup.number)}). Откройте его в реестре.`);
    }

    const [kase] = await tx
      .insert(schema.cases)
      .values({
        organizationId: orgId,
        year,
        number,
        rkaNumber,
        rkaDate: input.rkaDate || null,
        receivedAt: received,
        applicant: input.applicant.trim(),
        collegium: input.collegium?.trim() || null,
        collegiumSource: input.collegium?.trim() ? "Указано при регистрации" : null,
        collegiumManual: !!input.collegium?.trim(),
        summary: input.summary?.trim() || null,
        summarySource: input.summary?.trim() ? "Указано при регистрации" : null,
        summaryManual: !!input.summary?.trim(),
        lang,
        langConfirmed: !!input.lang,
        chairId: chair?.userId ?? null,
        secretaryId: user.orgRoles.includes("secretary") ? user.id : null,
      })
      .returning();
    const [cyc] = await tx.insert(schema.cycles).values({ organizationId: orgId, caseId: kase.id, number: 1 }).returning();
    await tx.update(schema.cases).set({ currentCycleId: cyc.id }).where(eq(schema.cases.id, kase.id));

    const versionIds: string[] = [];
    for (const f of stored) {
      const ext = f.name.split(".").pop()?.toLowerCase() ?? "bin";
      const [doc] = await tx
        .insert(schema.documents)
        .values({ organizationId: orgId, caseId: kase.id, cycleId: cyc.id, category: "incoming_original", title: f.name, lang, area: "executor_workspace" })
        .returning();
      const [ver] = await tx
        .insert(schema.documentVersions)
        .values({ organizationId: orgId, documentId: doc.id, version: 1, state: "approved", blobId: f.blobId, sha256: f.sha256, size: f.size, format: ext === "doc" ? "docx" : ext, filename: f.name, authorId: user.id })
        .returning();
      versionIds.push(ver.id);
    }

    await audit(tx, {
      orgId,
      actor,
      action: "case.register",
      objectType: "case",
      objectId: kase.id,
      caseId: kase.id,
      basis: "Обращение заведено вручную во вкладке «Поручения» (письмо не поступало на почту комиссии)",
      after: { number, year, rkaNumber, applicant: kase.applicant, manual: true, files: stored.map((f) => ({ name: f.name, sha256: f.sha256 })) },
    });
    return { caseId: kase.id, number, files: versionIds.length };
  });
}
