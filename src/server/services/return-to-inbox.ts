import "server-only";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { assertTransition, CASE } from "@/domain/states";
import { formatBase } from "@/domain/numbering";
import type { CaseState } from "@/domain/types";
import { audit } from "../audit";
import { CommandError, runCommand } from "../command";
import type { SessionUser } from "../auth";
import { cancelTx } from "./assignments";

/** Когда дело ещё можно вернуть в разбор: проекта нет, голосование не открывалось, в РКА ничего не уходило. */
export async function canReturnToInbox(caseId: string) {
  const kase = await db.query.cases.findFirst({ where: eq(schema.cases.id, caseId) });
  if (!kase) return { ok: false as const, reason: "Дело не найдено" };
  if (!["registered", "assigned"].includes(kase.state)) return { ok: false as const, reason: "Дело уже в работе у исполнителя или рассмотрено" };
  const cycles = await db.query.cycles.findMany({ where: eq(schema.cycles.caseId, caseId) });
  if (cycles.length > 1 || cycles.some((c) => c.state !== "preparation")) return { ok: false as const, reason: "По делу уже открывалось голосование" };
  const drafts = await db.query.documents.findFirst({ where: and(eq(schema.documents.caseId, caseId), inArray(schema.documents.category, ["draft", "conclusion"])) });
  if (drafts) return { ok: false as const, reason: "Исполнитель уже прислал проект заключения" };
  const pkg = await db.query.outgoings.findFirst({ where: and(eq(schema.outgoings.caseId, caseId), eq(schema.outgoings.kind, "rka_package")) });
  if (pkg) return { ok: false as const, reason: "По делу готовился комплект в РКА" };
  return { ok: true as const };
}

/**
 * «Вернуть в разбор почты»: ошибочная регистрация (не обращение, дополнение к другому делу и т. п.).
 * Поручение отменяется и доступ исполнителей закрывается; дело остаётся в истории как отменённое,
 * его номер освобождается для следующей регистрации; письма РКА снова ждут решения в «Разборе почты».
 */
export async function returnToInbox(user: SessionUser, input: { caseId: string; reason: string }) {
  return runCommand({ name: "case.return_to_inbox", user, permission: { action: "case.assign_executor", caseId: input.caseId } }, async ({ tx, actor, orgId }) => {
    const reason = input.reason.trim();
    if (reason.length < 5) throw new CommandError("Укажите причину возврата (не короче 5 символов)");
    const check = await canReturnToInbox(input.caseId);
    if (!check.ok) throw new CommandError(`Вернуть в разбор нельзя: ${check.reason}`);
    const kase = await tx.query.cases.findFirst({ where: and(eq(schema.cases.id, input.caseId), eq(schema.cases.organizationId, orgId)) });
    if (!kase) throw new CommandError("Дело не найдено");

    // Поручения: отменить, доступ закрыть.
    const live = await tx.query.assignments.findMany({ where: and(eq(schema.assignments.caseId, kase.id), notInArray(schema.assignments.state, ["done", "cancelled"])) });
    for (const a of live) {
      if (["approved_to_send", "sending"].includes(a.state)) throw new CommandError("Письмо исполнителю сейчас отправляется — повторите через минуту");
      await cancelTx(tx, { orgId, actor }, a, `Дело возвращено в разбор почты: ${reason}`, false);
    }

    // Входящие письма дела — снова в разбор. Вложения отвязываются от документов дела,
    // чтобы при новой регистрации стать документами нового дела; документы остаются в истории этого.
    const msgs = await tx.query.messages.findMany({ where: and(eq(schema.messages.caseId, kase.id), eq(schema.messages.direction, "in")) });
    for (const m of msgs) {
      await tx.update(schema.messages).set({ caseId: null, intakeState: "needs_review", attachBasis: null, attachedBy: null }).where(eq(schema.messages.id, m.id));
      await tx.update(schema.attachments).set({ documentVersionId: null }).where(eq(schema.attachments.messageId, m.id));
      await tx.insert(schema.tasks).values({ organizationId: orgId, kind: "intake_review", title: `Письмо возвращено в разбор: ${m.subject}`, detail: reason, assigneeRole: "chair", objectType: "message", objectId: m.id, dedupKey: `intake_return:${m.id}:${kase.id}` }).onConflictDoNothing();
      await audit(tx, { orgId, actor, action: "intake.return_to_inbox", objectType: "message", objectId: m.id, caseId: kase.id, before: { caseId: kase.id }, after: { caseId: null, intakeState: "needs_review" }, basis: reason });
    }

    // Дело — в отмену; номер освобождается (отрицательный номер скрывает дело из реестра и нумерации).
    assertTransition(CASE, "case", kase.state as CaseState, "cancelled");
    await tx
      .update(schema.cases)
      .set({ state: "cancelled", number: -Math.abs(kase.number), executorId: null, closedBasis: `Возвращено в разбор почты (было № ${formatBase(kase.number)}): ${reason}`, version: kase.version + 1, updatedAt: new Date() })
      .where(eq(schema.cases.id, kase.id));
    await tx.update(schema.tasks).set({ state: "done", resolvedAt: new Date(), resolvedBy: user.id }).where(and(eq(schema.tasks.caseId, kase.id), eq(schema.tasks.state, "open")));
    await audit(tx, { orgId, actor, action: "case.return_to_inbox", objectType: "case", objectId: kase.id, caseId: kase.id, before: { number: kase.number, state: kase.state }, after: { state: "cancelled", messages: msgs.length }, basis: reason });
    return { messageId: msgs[0]?.id ?? null, number: kase.number };
  });
}
