import "server-only";
import { and, count, desc, eq, gt, inArray, isNull, ne, notInArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { SessionUser } from "./auth";
import { caseIntakeCompleteness } from "./services/cases";

/**
 * Вкладка «Поручения»: все действующие обращения, разложенные по шагам маршрута
 * (поручение → проект → голосование → итог). Для каждого дела — один следующий шаг
 * и кто его делает. Права: только председатель и секретарь (как корень дела, ACL-01).
 */

export type Stage = "assign" | "approve" | "executor" | "review_draft" | "open_vote" | "voting" | "finish";

export interface BoardItem {
  caseId: string;
  number: number;
  year: number;
  applicant: string;
  rkaNumber: string | null;
  summary: string | null;
  stage: Stage;
  /** Что именно ждёт решения, одной строкой. */
  note: string;
  /** Почему шаг сейчас нельзя сделать (пусто — можно). */
  blockers: string[];
  /** Ждёт действия председателя (а не исполнителя или членов комиссии). */
  chairAction: boolean;
  executors: string[];
  deadline: string | null;
  overdue: boolean;
  votes?: { cast: number; total: number; closesAt: Date | null; broadcast: boolean };
  href: string;
  cta: string;
  updatedAt: Date;
}

const DONE_CASE = ["sent", "closed", "cancelled"];
const PRE_SEND = ["assigned_by_chair", "access_granting", "access_verified", "draft_ready", "text_on_approval", "approved_to_send", "sending"];

export async function assignmentBoard(u: SessionUser) {
  const orgId = u.orgId;
  const cases = await db.query.cases.findMany({
    where: and(eq(schema.cases.organizationId, orgId), notInArray(schema.cases.state, DONE_CASE)),
    orderBy: [desc(schema.cases.year), desc(schema.cases.number)],
  });
  const ids = cases.map((c) => c.id);
  const [cycles, assignments, users, drafts, votes, doneCount, inboxCount] = await Promise.all([
    ids.length ? db.query.cycles.findMany({ where: inArray(schema.cycles.caseId, ids) }) : [],
    ids.length ? db.query.assignments.findMany({ where: and(inArray(schema.assignments.caseId, ids), ne(schema.assignments.state, "cancelled")), orderBy: desc(schema.assignments.createdAt) }) : [],
    db.query.users.findMany({ where: eq(schema.users.organizationId, orgId) }),
    ids.length
      ? db
          .select({ caseId: schema.documents.caseId, cycleId: schema.documents.cycleId, n: count() })
          .from(schema.documents)
          .where(and(inArray(schema.documents.caseId, ids), eq(schema.documents.category, "draft")))
          .groupBy(schema.documents.caseId, schema.documents.cycleId)
      : [],
    ids.length
      ? db
          .select({ cycleId: schema.votes.cycleId, n: count() })
          .from(schema.votes)
          .innerJoin(schema.cycles, eq(schema.cycles.id, schema.votes.cycleId))
          .where(inArray(schema.cycles.caseId, ids))
          .groupBy(schema.votes.cycleId)
      : [],
    db.select({ n: count() }).from(schema.cases).where(and(eq(schema.cases.organizationId, orgId), inArray(schema.cases.state, DONE_CASE), gt(schema.cases.number, 0))),
    db
      .select({ n: count() })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.organizationId, orgId),
          inArray(schema.messages.intakeState, ["needs_review", "incomplete", "matched", "quarantine", "verified"]),
          isNull(schema.messages.caseId),
          eq(schema.messages.direction, "in"),
        ),
      ),
  ]);
  const name = (id: string) => users.find((x) => x.id === id)?.fullName ?? "—";
  const short = (id: string) => {
    const p = name(id).split(" ");
    return p.length >= 2 ? `${p[0]} ${p[1][0]}.${p[2] ? ` ${p[2][0]}.` : ""}` : name(id);
  };
  // Как в карточке дела: проект цикла, либо документ без цикла, если цикл в деле один.
  const draftCount = (caseId: string, cycleId: string, single: boolean) =>
    drafts.filter((d) => d.caseId === caseId && (d.cycleId === cycleId || (d.cycleId === null && single))).reduce((s, d) => s + d.n, 0);
  const votesBy = new Map(votes.map((v) => [v.cycleId, v.n]));
  const today = new Date().toISOString().slice(0, 10);

  const items: BoardItem[] = [];
  for (const k of cases) {
    const caseCycles = cycles.filter((c) => c.caseId === k.id).sort((a, b) => a.number - b.number);
    const c = caseCycles.find((x) => x.id === k.currentCycleId) ?? caseCycles[caseCycles.length - 1];
    if (!c) continue;
    const forCycle = assignments.filter((a) => a.caseId === k.id && (a.cycleId === c.id || (!!c.roundOf && a.cycleId === c.roundOf) || caseCycles.length === 1));
    const a = forCycle[0]; // самое новое
    const team = a ? [a.executorId, ...(((a.coExecutorIds as string[] | null) ?? []).filter((x) => x !== a.executorId))].map(short) : [];
    const deadline = a ? a.extendedUntil ?? a.deadline ?? null : null;
    const base = {
      caseId: k.id,
      number: k.number,
      year: k.year,
      applicant: k.applicant,
      rkaNumber: k.rkaNumber,
      summary: k.summary,
      executors: team,
      deadline,
      overdue: false,
      blockers: [] as string[],
      updatedAt: k.updatedAt,
    };
    const href = `/cases/${k.id}`;

    if (!a || a.state === "access_error") {
      const blockers: string[] = [];
      const comp = await caseIntakeCompleteness(db, k.id);
      if (!comp.complete) blockers.push("Не все вложения письма РКА сохранены. Откройте дело и исключите недоступные с основанием или дождитесь загрузки.");
      if (a?.state === "access_error") blockers.push("Прошлое назначение не прошло проверку доступа. Назначьте исполнителя заново.");
      items.push({ ...base, blockers, stage: "assign", note: c.number > 1 ? `Новый цикл №${c.number}: нужен исполнитель` : "Исполнитель не назначен", chairAction: true, href, cta: "Дать поручение" });
      continue;
    }
    if (PRE_SEND.includes(a.state)) {
      const sending = ["approved_to_send", "sending"].includes(a.state);
      items.push({ ...base, stage: "approve", note: sending ? "Поручение отправляется исполнителю" : a.state === "draft_ready" ? "Текст поручения отклонён — выберите исполнителя заново или верните текст" : "Текст поручения готов, письмо не отправлено", chairAction: !sending, href, cta: sending ? "Открыть" : "Проверить и отправить" });
      continue;
    }
    if (c.state === "preparation") {
      const hasDraft = draftCount(k.id, c.id, caseCycles.length === 1) > 0;
      if (!hasDraft) {
        items.push({ ...base, overdue: !!deadline && deadline < today, stage: "executor", note: "Исполнитель готовит проект заключения", chairAction: false, href: `${href}?tab=assignments`, cta: "Открыть" });
      } else {
        items.push({ ...base, stage: "review_draft", note: "Проект заключения получен", chairAction: true, href, cta: "Проверить проект" });
      }
      continue;
    }
    if (c.state === "preapproved") {
      items.push({ ...base, stage: "open_vote", note: "Проект одобрен, голосование не открыто", chairAction: true, href, cta: "Открыть голосование" });
      continue;
    }
    if (c.state === "voting") {
      const total = ((c.eligibleSnapshot as unknown[] | null) ?? []).length;
      const cast = votesBy.get(c.id) ?? 0;
      const broadcast = !!c.broadcastAt;
      items.push({
        ...base,
        stage: "voting",
        votes: { cast, total, closesAt: c.closesAt, broadcast },
        note: broadcast ? `Проголосовали ${cast} из ${total}` : "Голосование открыто, но приглашения ещё не разосланы",
        chairAction: !broadcast,
        href,
        cta: broadcast ? "Ход голосования" : "Разослать всем",
      });
      continue;
    }
    items.push({ ...base, stage: "finish", note: c.approvedAt ? "Заключение: PDF, подпись и отправка в РКА" : "Голосование закрыто: итог и окончательная редакция", chairAction: true, href, cta: "Продолжить" });
  }
  return { items, done: doneCount[0]?.n ?? 0, inbox: inboxCount[0]?.n ?? 0 };
}

/** Сколько дел ждут именно председателя — для счётчика в меню. */
export async function chairActionCount(u: SessionUser) {
  const { items } = await assignmentBoard(u);
  return items.filter((i) => i.chairAction).length;
}
