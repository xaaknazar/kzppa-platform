import "server-only";
import { and, ne, asc, desc, eq, inArray, isNull, lte, max, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db/client";
import { effectiveTally, needsQuorumCorrection, quorumRuleProblem, tally, type DecisionRule, type QuorumRule, type TallyCorrection, OUTCOME_LABEL } from "@/domain/quorum";
import { assertTransition, CASE, DOC_VERSION } from "@/domain/states";
import { formatBase, formatOutgoing } from "@/domain/numbering";
import { qrManifestHash, sha256Hex, type QrManifest } from "@/domain/hash";
import type { DocVersionState, VoteChoice } from "@/domain/types";
import { audit, SERVICE_ACTOR, type Actor } from "../audit";
import { enqueue } from "../outbox";
import { CommandError, expectVersion, runCommand } from "../command";
import { putImmutable, readBlob } from "../storage";
import type { SessionUser } from "../auth";
import { env } from "../env";
import { buildProtocolPdf, buildQuorumCorrectionPdf } from "../docs/protocol-pdf";
import { buildFinalConclusionPdf } from "../docs/conclusion-pdf";
import { qrPngBytes, verificationUrl } from "../docs/qr";
import { applicantFromSub, buildConclusionTpl4Docx, displayNumber } from "../docs/conclusion-tpl4";

const conclusionTitle = (lang: "ru" | "kk", supplementary: boolean) => (lang === "kk" ? (supplementary ? "Қосымша қорытынды" : "Қорытынды") : supplementary ? "Дополнительное заключение" : "Заключение");
import { CHAIR_APPROVED, CHAIR_APPROVED_LABEL, signatureMode } from "@/domain/policies";

/**
 * FLOW-04..08, FLOW-11..14, DEC-02, DEC-03. Циклы рассмотрения внутри одного дела.
 * Состояния цикла: preparation → preapproved → voting → closed → finalized.
 */

type Cycle = typeof schema.cycles.$inferSelect;

async function loadCycle(tx: Tx, cycleId: string, orgId: string) {
  const c = await tx.query.cycles.findFirst({ where: and(eq(schema.cycles.id, cycleId), eq(schema.cycles.organizationId, orgId)) });
  if (!c) throw new CommandError("Цикл рассмотрения не найден");
  const k = await tx.query.cases.findFirst({ where: eq(schema.cases.id, c.caseId) });
  return { cycle: c, kase: k! };
}

/** Исполнители дела по действующему поручению (ответственный первым); без поручения — исполнитель из карточки дела. */
async function caseExecutors(tx: Tx, kase: { id: string; executorId: string | null }) {
  const asg = await tx.query.assignments.findFirst({ where: and(eq(schema.assignments.caseId, kase.id), eq(schema.assignments.kind, "initial"), ne(schema.assignments.state, "cancelled")), orderBy: desc(schema.assignments.createdAt) });
  const ids = asg ? [asg.executorId, ...((asg.coExecutorIds as string[] | null) ?? []).filter((x) => x !== asg.executorId)] : kase.executorId ? [kase.executorId] : [];
  const rows = ids.length ? await tx.query.users.findMany({ where: inArray(schema.users.id, ids) }) : [];
  return ids.map((id) => rows.find((u) => u.id === id)).filter((x): x is NonNullable<typeof x> => !!x);
}

async function setVersionState(tx: Tx, versionId: string, to: DocVersionState) {
  const v = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, versionId) });
  if (!v) throw new CommandError("Версия документа не найдена");
  if (v.state === to) return v;
  assertTransition(DOC_VERSION, "document_version", v.state as DocVersionState, to);
  await tx.update(schema.documentVersions).set({ state: to }).where(eq(schema.documentVersions.id, versionId));
  return { ...v, state: to };
}

/** FLOW-04: обязательная предварительная проверка проекта председателем до обсуждения (AF). */
/** Задача «поступил проект» закрывается решением председателя по проекту. */
async function resolveDraftTasks(tx: Tx, caseId: string, userId: string) {
  await tx
    .update(schema.tasks)
    .set({ state: "done", resolvedAt: new Date(), resolvedBy: userId })
    .where(and(eq(schema.tasks.caseId, caseId), eq(schema.tasks.kind, "draft_review"), eq(schema.tasks.state, "open")));
}

export async function preapproveDraft(user: SessionUser, input: { cycleId: string; draftVersionId: string; decision: "approve" | "rework"; remarks?: string; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "draft.preapprove", user, permission: { action: "draft.preapprove", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (!["preparation", "preapproved"].includes(cycle.state)) throw new CommandError("Проект уже передан на обсуждение");
    const v = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, input.draftVersionId) });
    const d = v && (await tx.query.documents.findFirst({ where: eq(schema.documents.id, v.documentId) }));
    if (!v || !d || d.caseId !== kase.id || d.category !== "draft") throw new CommandError("Выберите проект заключения этого дела");
    if (input.decision === "rework") {
      if (!input.remarks?.trim()) throw new CommandError("Укажите замечания для доработки");
      await tx.update(schema.cycles).set({ version: cycle.version + 1 }).where(eq(schema.cycles.id, cycle.id));
      const asg = await tx.query.assignments.findFirst({ where: and(eq(schema.assignments.caseId, kase.id), eq(schema.assignments.state, "draft_submitted")) });
      if (asg) await tx.update(schema.assignments).set({ state: "on_rework", version: asg.version + 1 }).where(eq(schema.assignments.id, asg.id));
      await audit(tx, { orgId, actor, action: "draft.preapprove_rework", objectType: "document_version", objectId: v.id, caseId: kase.id, basis: input.remarks });
      await resolveDraftTasks(tx, kase.id, user.id);
      return { state: cycle.state };
    }
    if (v.state === "working") await setVersionState(tx, v.id, "on_approval");
    await tx.update(schema.cycles).set({ state: "preapproved", draftVersionId: v.id, preapprovedBy: user.id, preapprovedAt: new Date(), version: cycle.version + 1 }).where(eq(schema.cycles.id, cycle.id));
    if (kase.state === "assigned") await tx.update(schema.cases).set({ state: "in_progress" }).where(eq(schema.cases.id, kase.id));
    await audit(tx, { orgId, actor, action: "draft.preapprove", objectType: "document_version", objectId: v.id, caseId: kase.id, after: { sha256: v.sha256 } });
    await resolveDraftTasks(tx, kase.id, user.id);
    return { state: "preapproved" };
  });
}

/**
 * FLOW-05, DEC-03: открыть обсуждение и голосование. Фиксируются версия проекта, манифест,
 * снимок состава и правила кворума/решения на дату открытия. Члены получают доступ
 * только к папке обсуждения этого цикла.
 */
/**
 * FLOW-05 как в практике Комиссии: голосование открывается, и сначала персональное письмо уходит
 * только председателю — он проверяет письмо и страницу голосования. Затем «Разослать всем»:
 * письма уходят остальным участникам, срок (по умолчанию 24 часа) отсчитывается от рассылки.
 * Режим «сразу всем» оставлен для случаев, когда проверка не нужна.
 */
export const DEFAULT_VOTE_HOURS = 24;
/** Пока рассылки всем не было, срок условный: платформа не закроет голосование сама. */
const PROVISIONAL_MS = 30 * 86400_000;

export async function openVoting(user: SessionUser, input: { cycleId: string; closesAt?: string; hours?: number; testFirst?: boolean; materialVersionIds?: string[]; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "cycle.open_vote", user, permission: { action: "cycle.open_vote", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (cycle.state !== "preapproved" || !cycle.draftVersionId) throw new CommandError("Сначала предварительно одобрите проект");
    const testFirst = input.testFirst !== false;
    const now = Date.now();
    const closesAt = testFirst ? new Date(now + PROVISIONAL_MS) : input.closesAt ? new Date(input.closesAt) : new Date(now + voteHours(input.hours) * 3600_000);
    if (!(closesAt.getTime() > now)) throw new CommandError("Время окончания голосования должно быть в будущем");
    const org = await tx.query.organizations.findFirst({ where: eq(schema.organizations.id, orgId) });
    const members = await tx
      .select({ id: schema.users.id, fullName: schema.users.fullName, email: schema.users.email, voteMail: schema.users.voteMail })
      .from(schema.orgRoles)
      .innerJoin(schema.users, eq(schema.users.id, schema.orgRoles.userId))
      // Голосуют действующие члены комиссии с правом голоса (тот же отбор, что в расчёте кворума).
      .where(and(eq(schema.orgRoles.organizationId, orgId), eq(schema.orgRoles.role, "member"), eq(schema.users.status, "active"), eq(schema.users.votingRight, true)))
      .orderBy(asc(schema.users.fullName));
    if (!members.length) throw new CommandError("Состав комиссии пуст");
    const ruleProblem = quorumRuleProblem(org?.quorumRule as QuorumRule | null, members.length);
    if (ruleProblem) throw new CommandError(`Голосование не открыто: ${ruleProblem} Исправьте правило в «Администрирование → Общие настройки».`);
    const chairId = members.some((m) => m.id === user.id) ? user.id : kase.chairId;
    if (testFirst && !members.some((m) => m.id === chairId)) throw new CommandError("Председатель не входит в состав с правом голоса — проверочное письмо отправить некому. Выберите «Сразу разослать всем».");
    const draft = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, cycle.draftVersionId) });
    const frozenManifest = { draft: { versionId: draft!.id, sha256: draft!.sha256, filename: draft!.filename }, materials: input.materialVersionIds ?? [] };
    await tx
      .update(schema.cycles)
      .set({
        state: "voting",
        frozenManifest,
        eligibleSnapshot: members.map((m) => ({ userId: m.id, fullName: m.fullName })),
        quorumRule: org!.quorumRule,
        decisionRule: org!.decisionRule,
        openedAt: new Date(),
        closesAt,
        broadcastAt: testFirst ? null : new Date(),
        discussionNotifiedAt: new Date(),
        version: cycle.version + 1,
      })
      .where(eq(schema.cycles.id, cycle.id));
    // Пакетно: доступ к папке обсуждения и персональные приглашения (FLOW-05, FLOW-13).
    await tx.insert(schema.caseMembers).values(members.map((m) => ({ organizationId: orgId, caseId: kase.id, userId: m.id, role: "voter", cycleId: cycle.id, grantedBy: user.id })));
    const invitations = await Promise.all(members.map(async (m) => ({ organizationId: orgId, cycleId: cycle.id, memberId: m.id, token: (await sha256Hex(`${cycle.id}:${m.id}:${crypto.randomUUID()}`)).slice(0, 40), deliveryState: "pending" })));
    const created = await tx.insert(schema.voteInvitations).values(invitations).onConflictDoNothing().returning({ id: schema.voteInvitations.id, memberId: schema.voteInvitations.memberId });
    const noMail = new Set(members.filter((m) => !m.voteMail).map((m) => m.id));
    // FLOW-05: персональные письма уходят с почты комиссии через outbox (повторы, без дублей).
    for (const inv of created) {
      if (testFirst ? inv.memberId !== chairId : noMail.has(inv.memberId) && inv.memberId !== chairId) continue;
      await enqueue(tx, { orgId, type: "vote.invite", aggregateType: "cycle", aggregateId: cycle.id, payload: { invitationId: inv.id }, idempotencyKey: `vote.invite:${inv.id}` });
    }
    if (!testFirst) await markNoMail(tx, cycle.id, [...noMail].filter((id) => id !== chairId));
    // Документ обсуждения доступен членам только на чтение.
    const draftDoc = await tx.query.documents.findFirst({ where: eq(schema.documents.id, draft!.documentId) });
    if (draftDoc) await tx.update(schema.documents).set({ area: "discussion", cycleId: cycle.id }).where(eq(schema.documents.id, draftDoc.id));
    if (kase.state === "in_progress" || kase.state === "rework") {
      assertTransition(CASE, "case", kase.state as never, "review");
      await tx.update(schema.cases).set({ state: "review", updatedAt: new Date() }).where(eq(schema.cases.id, kase.id));
    }
    await audit(tx, { orgId, actor, action: "cycle.open_vote", objectType: "cycle", objectId: cycle.id, caseId: kase.id, after: { composition: members.length, closesAt, testFirst, draftSha256: draft!.sha256 } });
    return { composition: members.length, testFirst };
  });
}

function voteHours(h?: number) {
  const n = Number(h ?? DEFAULT_VOTE_HOURS);
  if (!Number.isFinite(n) || n < 1 || n > 24 * 14) throw new CommandError("Срок голосования — от 1 часа до 14 дней");
  return n;
}

async function markNoMail(tx: Tx, cycleId: string, memberIds: string[]) {
  if (!memberIds.length) return;
  await tx.update(schema.voteInvitations).set({ deliveryState: "no_mail" }).where(and(eq(schema.voteInvitations.cycleId, cycleId), inArray(schema.voteInvitations.memberId, memberIds), isNull(schema.voteInvitations.sentAt)));
}

/** «Разослать всем»: письма остальным участникам; срок голосования — от этого момента. */
export async function broadcastVoting(user: SessionUser, input: { cycleId: string; hours?: number; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "cycle.broadcast_vote", user, permission: { action: "cycle.open_vote", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (cycle.state !== "voting") throw new CommandError("Голосование не открыто");
    if (cycle.broadcastAt) throw new CommandError("Рассылка всем участникам уже выполнена");
    const hours = voteHours(input.hours);
    const now = new Date();
    const closesAt = new Date(now.getTime() + hours * 3600_000);
    await tx.update(schema.cycles).set({ broadcastAt: now, closesAt, version: cycle.version + 1 }).where(eq(schema.cycles.id, cycle.id));
    const rows = await tx
      .select({ id: schema.voteInvitations.id, memberId: schema.voteInvitations.memberId, voteMail: schema.users.voteMail })
      .from(schema.voteInvitations)
      .innerJoin(schema.users, eq(schema.users.id, schema.voteInvitations.memberId))
      .where(and(eq(schema.voteInvitations.cycleId, cycle.id), isNull(schema.voteInvitations.sentAt), eq(schema.voteInvitations.deliveryState, "pending")));
    let queued = 0;
    for (const r of rows) {
      if (!r.voteMail) continue;
      await enqueue(tx, { orgId, type: "vote.invite", aggregateType: "cycle", aggregateId: cycle.id, payload: { invitationId: r.id }, idempotencyKey: `vote.invite:${r.id}` });
      queued++;
    }
    await markNoMail(tx, cycle.id, rows.filter((r) => !r.voteMail).map((r) => r.memberId));
    await audit(tx, { orgId, actor, action: "cycle.broadcast_vote", objectType: "cycle", objectId: cycle.id, caseId: kase.id, after: { queued, closesAt, hours } });
    return { queued, closesAt: closesAt.toISOString() };
  });
}

/**
 * Второй (и следующий) тур: новый цикл в том же деле после завершённого голосования — новый проект
 * от исполнителя (или прежний текст на повторное голосование), новые персональные ссылки.
 * Протокол и голоса прошлого тура не меняются.
 */
export async function startNewRound(user: SessionUser, input: { cycleId: string; basis: string; reuseDraft?: boolean; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "cycle.new_round", user, permission: { action: "cycle.open_vote", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (cycle.state !== "closed" || cycle.approvedAt) throw new CommandError("Новый тур открывается после завершённого голосования и до утверждения окончательной редакции");
    if (kase.currentCycleId !== cycle.id) throw new CommandError("Новый тур уже открыт — обновите страницу");
    const basis = input.basis.trim();
    if (basis.length < 5) throw new CommandError("Укажите основание нового тура");
    const [last] = await tx.select({ m: max(schema.cycles.number) }).from(schema.cycles).where(eq(schema.cycles.caseId, kase.id));
    const [next] = await tx
      .insert(schema.cycles)
      .values({ organizationId: orgId, caseId: kase.id, number: (last?.m ?? 0) + 1, parentCycleId: cycle.id, roundOf: cycle.roundOf ?? cycle.id, supplementary: cycle.supplementary, basis, state: "preparation" })
      .returning();
    if (input.reuseDraft && cycle.draftVersionId) {
      const v = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, cycle.draftVersionId) });
      const d = v ? await tx.query.documents.findFirst({ where: eq(schema.documents.id, v.documentId) }) : null;
      if (v && d) {
        const [doc] = await tx.insert(schema.documents).values({ organizationId: orgId, caseId: kase.id, cycleId: next.id, category: "draft", title: d.title, lang: d.lang, area: "executor_workspace" }).returning();
        await tx.insert(schema.documentVersions).values({ organizationId: orgId, documentId: doc.id, version: 1, state: "on_approval", blobId: v.blobId, sha256: v.sha256, size: v.size, format: v.format, filename: v.filename, authorId: v.authorId, createdFrom: v.id, generator: { kind: "carried_to_round", fromCycle: cycle.number } });
      }
    }
    // Исполнитель снова присылает проект: поручение — в доработку (если оно было «проект представлен»).
    const asg = await tx.query.assignments.findFirst({ where: and(eq(schema.assignments.caseId, kase.id), eq(schema.assignments.kind, "initial"), ne(schema.assignments.state, "cancelled")), orderBy: desc(schema.assignments.createdAt) });
    if (asg?.state === "draft_submitted" && !input.reuseDraft) await tx.update(schema.assignments).set({ state: "on_rework", version: asg.version + 1 }).where(eq(schema.assignments.id, asg.id));
    const to = kase.state === "review" ? "rework" : kase.state;
    if (to !== kase.state) assertTransition(CASE, "case", kase.state as never, to as never);
    await tx.update(schema.cases).set({ currentCycleId: next.id, state: to, version: kase.version + 1, updatedAt: new Date() }).where(eq(schema.cases.id, kase.id));
    await audit(tx, { orgId, actor, action: "cycle.new_round", objectType: "cycle", objectId: next.id, caseId: kase.id, basis, after: { parentCycle: cycle.number, number: next.number, reuseDraft: !!input.reuseDraft } });
    return { cycleId: next.id, number: next.number };
  });
}

/** FLOW-06: голос идентифицирован, привязан к участнику и снимку проекта; пересылка ссылки не даёт права. */
export async function castVote(user: SessionUser, input: { cycleId: string; choice: VoteChoice; comment?: string; specialOpinion?: string; idempotencyKey: string }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "vote.cast", user, idempotencyKey: input.idempotencyKey, permission: { action: "vote.cast", caseId: c0?.caseId, cycleId: input.cycleId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    if (cycle.state !== "voting") throw new CommandError("Голосование по этому циклу не идёт");
    if (cycle.closesAt && cycle.closesAt.getTime() < Date.now()) throw new CommandError("Срок голосования истёк");
    if (!["for", "against", "abstain"].includes(input.choice)) throw new CommandError("Неверный вариант голоса");
    const snap = (cycle.eligibleSnapshot as { userId: string }[]) ?? [];
    if (!snap.some((s) => s.userId === user.id)) throw new CommandError("Вы не входите в состав, имеющий право голоса в этом цикле");
    const existing = await tx.query.votes.findFirst({ where: and(eq(schema.votes.cycleId, cycle.id), eq(schema.votes.memberId, user.id)) });
    if (existing) throw new CommandError("Ваш голос уже учтён и не может быть изменён");
    await tx.insert(schema.votes).values({ organizationId: orgId, cycleId: cycle.id, memberId: user.id, choice: input.choice, comment: input.comment?.trim() || null, specialOpinion: input.specialOpinion?.trim() || null, draftVersionId: cycle.draftVersionId! });
    await audit(tx, { orgId, actor, action: "vote.cast", objectType: "cycle", objectId: cycle.id, caseId: kase.id, after: { draftVersionId: cycle.draftVersionId } });
    return { ok: true };
  });
}

/** FLOW-07, FLOW-12: закрытие голосования и автоматический протокол в том же деле. */
export async function closeVoting(user: SessionUser, input: { cycleId: string; earlyBasis?: string; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "cycle.close_vote", user, permission: { action: "cycle.open_vote", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    return closeVotingTx(tx, actor, orgId, input.cycleId, input.earlyBasis);
  });
}

/**
 * FLOW-07: по окончании срока голосование закрывается платформой и протокол формируется
 * автоматически (вызывается из cron). Досрочное закрытие — только председателем с основанием.
 */
export async function closeExpiredVotings(): Promise<{ cycleId: string; outcome?: string; error?: string }[]> {
  const due = await db
    .select({ id: schema.cycles.id, orgId: schema.cycles.organizationId })
    .from(schema.cycles)
    .where(and(eq(schema.cycles.state, "voting"), lte(schema.cycles.closesAt, new Date())));
  const out: { cycleId: string; outcome?: string; error?: string }[] = [];
  for (const c of due) {
    try {
      const r = await db.transaction((tx) => closeVotingTx(tx, { ...SERVICE_ACTOR, label: "Платформа (истёк срок голосования)" }, c.orgId, c.id));
      out.push({ cycleId: c.id, outcome: r.outcome });
    } catch (e) {
      out.push({ cycleId: c.id, error: (e as Error).message });
    }
  }
  return out;
}

async function closeVotingTx(tx: Tx, actor: Actor, orgId: string, cycleId: string, earlyBasis?: string) {
  {
    const input = { earlyBasis };
    const { cycle, kase } = await loadCycle(tx, cycleId, orgId);
    // Блокировка строки цикла: ручное и автоматическое закрытие не выполнятся дважды.
    await tx.execute(sql`select 1 from cycles where id = ${cycle.id} for update`);
    const fresh = await tx.query.cycles.findFirst({ where: eq(schema.cycles.id, cycle.id) });
    if (fresh?.state !== "voting") throw new CommandError("Голосование не открыто");
    const early = !!cycle.closesAt && cycle.closesAt.getTime() > Date.now();
    if (early && (!input.earlyBasis || input.earlyBasis.trim().length < 5)) throw new CommandError("Досрочное закрытие требует основания");
    const snap = (cycle.eligibleSnapshot as { userId: string; fullName: string }[]) ?? [];
    const votes = await tx.query.votes.findMany({ where: eq(schema.votes.cycleId, cycle.id) });
    const t = tally({
      eligibleMemberIds: snap.map((s) => s.userId),
      recusedMemberIds: (cycle.recused as string[]) ?? [],
      votes: votes.map((v) => ({ memberId: v.memberId, choice: v.choice as VoteChoice, comment: v.comment })),
      quorumRule: cycle.quorumRule as QuorumRule,
      decisionRule: cycle.decisionRule as DecisionRule,
      chairMemberId: kase.chairId,
    });
    const name = new Map(snap.map((s) => [s.userId, s.fullName]));
    const org = await tx.query.organizations.findFirst({ where: eq(schema.organizations.id, orgId) });
    const team = await caseExecutors(tx, kase);
    const exec = team[0] ?? null;
    const chair = kase.chairId ? await tx.query.users.findFirst({ where: eq(schema.users.id, kase.chairId) }) : null;
    const draft = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, cycle.draftVersionId!) });
    const closedAt = new Date();
    const pdf = await buildProtocolPdf({
      lang: (kase.lang as "ru" | "kk") ?? "ru",
      commissionName: org!.name,
      caseNumber: formatBase(kase.number),
      cycleNumber: cycle.number,
      applicant: kase.applicant,
      executorFullName: team.map((u) => u.fullName).join(", ") || "—",
      chairFullName: chair?.fullName ?? "—",
      draftVersionLabel: `${draft?.filename ?? "проект"} (версия ${draft?.version ?? "?"})`,
      draftSha256: draft?.sha256 ?? "",
      openedAt: cycle.openedAt!,
      closedAt,
      eligible: snap.map((s) => ({ fullName: s.fullName })),
      votes: votes
        .map((v) => ({ fullName: name.get(v.memberId) ?? v.memberId, choice: v.choice as VoteChoice, comment: v.comment, specialOpinion: v.specialOpinion }))
        .sort((a, b) => a.fullName.localeCompare(b.fullName, "ru")),
      notParticipated: snap.filter((s) => !votes.some((v) => v.memberId === s.userId)).map((s) => ({ fullName: s.fullName })),
      tally: t,
    } as Parameters<typeof buildProtocolPdf>[0]);
    const blob = await putImmutable(orgId, pdf, "application/pdf", undefined, tx);
    const [doc] = await tx.insert(schema.documents).values({ organizationId: orgId, caseId: kase.id, cycleId: cycle.id, category: "protocol", title: `Протокол голосования, дело №${formatBase(kase.number)}, цикл ${cycle.number}`, lang: kase.lang, area: "root" }).returning();
    const [ver] = await tx.insert(schema.documentVersions).values({ organizationId: orgId, documentId: doc.id, version: 1, state: "approved", blobId: blob.id, sha256: blob.sha256, size: blob.size, format: "pdf", filename: `protocol-${formatBase(kase.number)}-${cycle.number}.pdf`, generator: { kind: "protocol", template: "protocol-v1" } }).returning();
    await tx
      .update(schema.cycles)
      .set({ state: "closed", closedAt, earlyCloseBasis: early ? input.earlyBasis!.trim() : null, tally: t, protocolVersionId: ver.id, protocolHash: blob.sha256, version: cycle.version + 1 })
      .where(eq(schema.cycles.id, cycle.id));
    // Доступ голосовавших к папке обсуждения закрытого цикла — по политике (DEC-03); пока оставляем чтение.
    await audit(tx, { orgId, actor, action: "cycle.close_vote", objectType: "cycle", objectId: cycle.id, caseId: kase.id, after: { tally: t, protocolHash: blob.sha256 }, basis: early ? input.earlyBasis : null });
    return { outcome: t.outcome, label: OUTCOME_LABEL[t.outcome] };
  }
}

/**
 * Уточнение расчёта кворума по закрытому голосованию — решение председателя.
 * Голоса, состав и протокол не меняются: по тем же голосам применяется действующее правило кворума,
 * результат оформляется отдельным актом со ссылкой на хеш протокола.
 */
export async function correctQuorum(user: SessionUser, input: { cycleId: string; basis: string; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "cycle.correct_quorum", user, permission: { action: "conclusion.finalize", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (cycle.state !== "closed" || !cycle.protocolHash) throw new CommandError("Уточнение оформляется только по закрытому голосованию с протоколом");
    if (cycle.finalRoute) throw new CommandError("По этому циклу решение уже принято в работу");
    if (!needsQuorumCorrection(cycle)) throw new CommandError("Уточнение не требуется: правило кворума применялось к составу этого голосования");
    const basis = input.basis.trim();
    if (basis.length < 10) throw new CommandError("Укажите основание уточнения");
    const org = await tx.query.organizations.findFirst({ where: eq(schema.organizations.id, orgId) });
    const rule = org!.quorumRule as QuorumRule;
    const snap = (cycle.eligibleSnapshot as { userId: string }[]) ?? [];
    const problem = quorumRuleProblem(rule, snap.length);
    if (problem) throw new CommandError(problem);
    const votes = await tx.query.votes.findMany({ where: eq(schema.votes.cycleId, cycle.id) });
    const t = tally({
      eligibleMemberIds: snap.map((m) => m.userId),
      recusedMemberIds: (cycle.recused as string[]) ?? [],
      votes: votes.map((v) => ({ memberId: v.memberId, choice: v.choice as VoteChoice })),
      quorumRule: rule,
      decisionRule: cycle.decisionRule as DecisionRule,
      chairMemberId: kase.chairId,
    });
    const at = new Date();
    const pdf = await buildQuorumCorrectionPdf({
      commissionName: org!.name,
      caseNumber: formatBase(kase.number),
      cycleNumber: cycle.number,
      applicant: kase.applicant,
      chairFullName: user.fullName,
      protocolHash: cycle.protocolHash,
      closedAt: cycle.closedAt!,
      at,
      basis,
      oldProblem: quorumRuleProblem(cycle.quorumRule as QuorumRule, snap.length)!,
      tally: t,
    });
    const blob = await putImmutable(orgId, pdf, "application/pdf", undefined, tx);
    const title = `Уточнение расчёта кворума, дело №${formatBase(kase.number)}, цикл ${cycle.number}`;
    const [doc] = await tx.insert(schema.documents).values({ organizationId: orgId, caseId: kase.id, cycleId: cycle.id, category: "protocol", title, lang: "ru", area: "root" }).returning();
    const [ver] = await tx.insert(schema.documentVersions).values({ organizationId: orgId, documentId: doc.id, version: 1, state: "approved", blobId: blob.id, sha256: blob.sha256, size: blob.size, format: "pdf", filename: `${title}.pdf`, authorId: user.id, generator: { kind: "quorum_correction" } }).returning();
    const correction: TallyCorrection = { tally: t, quorumRule: rule, basis, by: user.id, byName: user.fullName, at: at.toISOString(), protocolHash: cycle.protocolHash, documentVersionId: ver.id };
    await tx.update(schema.cycles).set({ tallyCorrection: correction, version: cycle.version + 1 }).where(eq(schema.cycles.id, cycle.id));
    await audit(tx, { orgId, actor, action: "cycle.correct_quorum", objectType: "cycle", objectId: cycle.id, caseId: kase.id, basis, before: { tally: cycle.tally, quorumRule: cycle.quorumRule }, after: { tally: t, quorumRule: rule, protocolHash: cycle.protocolHash, act: blob.sha256 } });
    return { outcome: t.outcome, label: OUTCOME_LABEL[t.outcome] };
  });
}

/**
 * FLOW-08: два маршрута. «Принять без изменений как финал» — та же проверенная версия
 * без повторной отправки файла. «Запросить доработку» — поручение исполнителю на финализацию.
 */
export async function chooseFinalRoute(user: SessionUser, input: { cycleId: string; route: "as_is" | "rework"; remarks?: string; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "conclusion.route", user, permission: { action: "conclusion.finalize", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (cycle.state !== "closed") throw new CommandError("Сначала завершите голосование и сформируйте протокол");
    const t = effectiveTally(cycle);
    if (input.route === "as_is") {
      if (t?.outcome !== "accepted") throw new CommandError("Принять без изменений можно только при принятом решении по протоколу");
      await tx.update(schema.cycles).set({ finalRoute: "as_is", finalVersionId: cycle.draftVersionId, version: cycle.version + 1 }).where(eq(schema.cycles.id, cycle.id));
    } else {
      if (!input.remarks?.trim()) throw new CommandError("Зафиксируйте замечания для доработки (в том числе устные)");
      await tx.update(schema.cycles).set({ finalRoute: "rework", version: cycle.version + 1 }).where(eq(schema.cycles.id, cycle.id));
      await tx.update(schema.cases).set({ state: "rework", updatedAt: new Date() }).where(eq(schema.cases.id, kase.id));
    }
    await audit(tx, { orgId, actor, action: `conclusion.route_${input.route}`, objectType: "cycle", objectId: cycle.id, caseId: kase.id, basis: input.remarks ?? null });
    return { route: input.route };
  });
}

/** FLOW-14: утвердить окончательную редакцию (W, X). Номер заключения (V) — по правилу DOC-08. */
export async function approveFinal(user: SessionUser, input: { cycleId: string; versionId: string; conformityNote?: string; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "conclusion.approve", user, permission: { action: "conclusion.finalize", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (cycle.state !== "closed" || !cycle.finalRoute) throw new CommandError("Сначала выберите маршрут финализации");
    if (cycle.finalRoute === "as_is" && input.versionId !== cycle.draftVersionId) throw new CommandError("При принятии без изменений финалом может быть только проголосованная версия");
    if (cycle.finalRoute === "rework") {
      if (input.versionId === cycle.draftVersionId) throw new CommandError("Ожидается доработанная редакция от исполнителя");
      if (!input.conformityNote || input.conformityNote.trim().length < 5) throw new CommandError("Отметьте, как учтены замечания: нельзя приписать новой редакции одобрение старой без проверки (FLOW-14)");
    }
    const t = effectiveTally(cycle);
    if (t?.outcome !== "accepted") throw new CommandError("Утверждение возможно только при принятом решении");
    // Номер заключения: основа номера дела + индекс по числу ранее утверждённых заключений дела.
    const approvedBefore = (await tx.query.cycles.findMany({ where: and(eq(schema.cycles.caseId, kase.id)) })).filter((c) => c.conclusionNumber && c.id !== cycle.id).length;
    const conclusionNumber = formatOutgoing({ caseNumber: kase.number, repeatIndex: approvedBefore });
    await tx.update(schema.cycles).set({ finalVersionId: input.versionId, approvedBy: user.id, approvedAt: new Date(), conclusionNumber, conclusionDate: new Date().toISOString().slice(0, 10), version: cycle.version + 1 }).where(eq(schema.cycles.id, cycle.id));
    const v = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, input.versionId) });
    if (v?.state === "working") await setVersionState(tx, v.id, "on_approval");
    if (v && ["working", "on_approval"].includes(v.state)) await setVersionState(tx, v.id, "approved");
    if (["review", "rework", "in_progress"].includes(kase.state)) await tx.update(schema.cases).set({ state: "approved", resultCode: "accepted", resultAt: new Date(), updatedAt: new Date() }).where(eq(schema.cases.id, kase.id));
    await audit(tx, { orgId, actor, action: "conclusion.approve", objectType: "document_version", objectId: input.versionId, caseId: kase.id, after: { conclusionNumber }, basis: input.conformityNote ?? null });
    await resolveDraftTasks(tx, kase.id, user.id);
    return { conclusionNumber };
  });
}

/**
 * DOC-03..05, DOC-12: подготовить PDF с постоянным QR ДО подписи. Манифест фиксируется,
 * его хеш кодируется в QR-адресе, затем формируется PDF; хеш PDF сохраняется отдельно.
 */
export async function prepareSignablePdf(user: SessionUser, input: { cycleId: string; expectedVersion: number }) {
  const c0 = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, input.cycleId) });
  return runCommand({ name: "conclusion.prepare_pdf", user, permission: { action: "conclusion.finalize", caseId: c0?.caseId } }, async ({ tx, actor, orgId }) => {
    const { cycle, kase } = await loadCycle(tx, input.cycleId, orgId);
    expectVersion(cycle.version, input.expectedVersion);
    if (!cycle.approvedAt || !cycle.finalVersionId) throw new CommandError("Окончательная редакция ещё не утверждена");
    const existingCard = await tx.query.qrCards.findFirst({ where: eq(schema.qrCards.cycleId, cycle.id) });
    if (existingCard) {
      const v = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, existingCard.documentVersionId) });
      if (v && v.state !== "superseded") throw new CommandError("PDF для подписи уже подготовлен");
    }
    const source = await tx.query.documentVersions.findFirst({ where: eq(schema.documentVersions.id, cycle.finalVersionId) });
    if (!source?.blobId) throw new CommandError("Файл окончательной редакции не найден");
    const fmt = (source.format ?? "").toLowerCase();
    if (fmt !== "pdf" && fmt !== "docx") throw new CommandError("Для подготовки PDF нужен файл Word (DOCX) или PDF");
    const team = await caseExecutors(tx, kase);
    const exec = team[0] ?? null;
    const chair = await tx.query.users.findFirst({ where: eq(schema.users.id, cycle.approvedBy!) });
    const t = effectiveTally(cycle)!;
    // Режим без ЭЦП: утверждение председателем в платформе делает заключение окончательным.
    const org = await tx.query.organizations.findFirst({ where: eq(schema.organizations.id, orgId) });
    const approvedWithoutEds = signatureMode(org?.policies) === "chair_approval";
    const [convDoc] = await tx
      .insert(schema.documents)
      .values({ organizationId: orgId, caseId: kase.id, cycleId: cycle.id, category: "conclusion", title: `${cycle.supplementary ? "Дополнительное заключение" : "Заключение"} №${cycle.conclusionNumber}`, lang: kase.conclusionLang ?? kase.lang, area: "signed" })
      .returning();
    const [ver] = await tx
      .insert(schema.documentVersions)
      .values({ organizationId: orgId, documentId: convDoc.id, version: 1, state: "working", format: "pdf", filename: `${conclusionTitle(((kase.conclusionLang ?? kase.lang) === "kk" ? "kk" : "ru"), cycle.supplementary)} № ${displayNumber(cycle.conclusionNumber ?? "").replace(/\//g, "-")} — с QR.pdf`, createdFrom: source.id, authorId: user.id })
      .returning();
    const manifest: QrManifest = {
      caseId: kase.id,
      caseNumber: formatBase(kase.number),
      cycleId: cycle.id,
      cycleNumber: cycle.number,
      documentVersionId: ver.id,
      conclusionNumber: cycle.conclusionNumber!,
      conclusionDate: cycle.conclusionDate!,
      applicant: kase.applicant,
      executorFullName: team.map((u) => u.fullName).join(", ") || "—",
      chairFullName: chair?.fullName ?? "—",
      approvedAt: cycle.approvedAt.toISOString(),
      protocolHash: cycle.protocolHash ?? "",
      vote: { composition: t.composition, participated: t.participated, for: t.for, against: t.against, abstain: t.abstain, notParticipated: t.notParticipated, quorumReached: t.quorumReached, outcome: t.outcome },
      supplementary: cycle.supplementary,
    };
    const manifestHash = await qrManifestHash(manifest);
    const token = (await sha256Hex(`${ver.id}:${crypto.randomUUID()}`)).slice(0, 32);
    const qrUrl = verificationUrl(token, manifestHash);
    const src = await readBlob(source.blobId, tx);
    const lang = (((kase.conclusionLang ?? kase.lang) as "ru" | "kk") ?? "ru") === "kk" ? "kk" : "ru";
    // Шаблон Комиссии №4: заключение из Word исполнителя переоформляется (текст не меняется) —
    // блок «Утверждаю», № заключения, город/дата, подпись, QR. Итог: PDF (в РКА) и DOCX с тем же QR.
    let tpl: { sub: string[]; issues: string[]; docxWithQr: Uint8Array } | null = null;
    let pdfSource: { bytes: Uint8Array; format: "pdf" | "docx"; filename: string } = { bytes: src.bytes, format: fmt as "pdf" | "docx", filename: source.filename ?? "conclusion" };
    // Коллективное поручение: подписи всех исполнителей, если их нет в проекте.
    const teamNames = team.map((u) => u.fullName);
    if (fmt === "docx") {
      const base = { source: src.bytes, lang, number: cycle.conclusionNumber!, approvedDate: cycle.conclusionDate!, chairFullName: chair?.fullName ?? "", applicant: kase.applicant, executorFullName: exec?.fullName ?? null, executorFullNames: teamNames, supplementary: cycle.supplementary } as const;
      try {
        const plain = await buildConclusionTpl4Docx(base);
        const withQr = await buildConclusionTpl4Docx({ ...base, qrPng: await qrPngBytes(qrUrl, 600) });
        if (plain.issues.some((x) => x.startsWith("Текст основной части"))) throw new Error(plain.issues.join("; "));
        tpl = { sub: plain.sub, issues: plain.issues, docxWithQr: withQr.bytes };
        pdfSource = { bytes: plain.bytes, format: "docx", filename: `${conclusionTitle(lang, cycle.supplementary)} № ${displayNumber(cycle.conclusionNumber!)}.docx` };
      } catch (e) {
        throw new CommandError(`Оформление по шаблону №4 не удалось: ${(e as Error).message}`);
      }
    }
    const built = await buildFinalConclusionPdf({ source: pdfSource, qrUrl, lang, template: tpl ? "tpl4" : undefined });
    if (!built.textCheck.ok) throw new CommandError(`Проверка PDF не пройдена: ${built.textCheck.issues.join("; ")}`);
    const blob = await putImmutable(orgId, built.bytes, "application/pdf", undefined, tx);
    const applicantGenitive = tpl ? applicantFromSub(tpl.sub, lang) : null;
    await tx.update(schema.documentVersions).set({ blobId: blob.id, sha256: blob.sha256, size: blob.size, generator: { ...built.generator, qrPlacement: built.qrPlacement, pages: built.pages, envAppUrl: env.appUrl, applicantGenitive, templateNotes: tpl?.issues ?? [] } }).where(eq(schema.documentVersions.id, ver.id));
    if (tpl) {
      // DOCX с QR — для правки и архива (в РКА уходит PDF, как в практике).
      const dblob = await putImmutable(orgId, tpl.docxWithQr, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", undefined, tx);
      const [dd] = await tx.insert(schema.documents).values({ organizationId: orgId, caseId: kase.id, cycleId: cycle.id, category: "conclusion", title: `${conclusionTitle(lang, cycle.supplementary)} № ${displayNumber(cycle.conclusionNumber!)} (Word)`, lang, area: "signed" }).returning();
      await tx.insert(schema.documentVersions).values({ organizationId: orgId, documentId: dd.id, version: 1, state: "approved", blobId: dblob.id, sha256: dblob.sha256, size: dblob.size, format: "docx", filename: `${conclusionTitle(lang, cycle.supplementary)} № ${displayNumber(cycle.conclusionNumber!).replace(/\//g, "-")} — с QR.docx`, createdFrom: source.id, authorId: user.id, generator: { kind: "conclusion_tpl4_docx", pdfVersionId: ver.id } });
    }
    await setVersionState(tx, ver.id, "on_approval");
    await setVersionState(tx, ver.id, "approved");
    await setVersionState(tx, ver.id, "ready_to_sign");
    await tx.insert(schema.qrCards).values({ organizationId: orgId, caseId: kase.id, cycleId: cycle.id, documentVersionId: ver.id, token, manifest, manifestHash, pdfSha256: blob.sha256, signatureStatus: approvedWithoutEds ? { state: CHAIR_APPROVED, label: CHAIR_APPROVED_LABEL.ru, approvedBy: chair?.fullName ?? null, approvedAt: cycle.approvedAt.toISOString() } : { state: "not_signed", label: "Подпись ещё не подтверждена" } });
    await audit(tx, { orgId, actor, action: "conclusion.prepare_pdf", objectType: "document_version", objectId: ver.id, caseId: kase.id, after: { manifestHash, pdfSha256: blob.sha256, qrPlacement: built.qrPlacement } });
    return { versionId: ver.id, token };
  });
}

export async function cyclesOf(caseId: string): Promise<Cycle[]> {
  return db.query.cycles.findMany({ where: eq(schema.cycles.caseId, caseId), orderBy: asc(schema.cycles.number) });
}
