import "server-only";
import { and, ne, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { formatBase } from "@/domain/numbering";
import { salutationRu } from "@/domain/templates";
import { getMailAdapter, getPrimaryAccount } from "@/integrations/mail";
import { MailAuthError } from "@/integrations/mail/types";
import { registerHandler, type OutboxRow } from "../outbox";
import { env } from "../env";
import { inviteText } from "@/domain/vote-invite";
import { DEFAULT_VOTE_HOURS } from "../services/cycles";

/**
 * FLOW-05, FLOW-13. Персональное приглашение к голосованию — письмо с почты комиссии, как в практике
 * Комиссии: персональная ссылка /p/<код> открывает проект и материалы и принимает голос без входа.
 * Код ссылки — случайный и действует только для этого участника и этого цикла. Приглашение,
 * доставка, открытие и голос — разные события; молчание голосом не считается.
 * Язык письма — по языку дела (RU/KK).
 * Заголовок X-KZPPA-Outgoing-Id = svc-vote-…: служебное письмо, входящий разбор его пропускает.
 */

async function inviteHandler(row: OutboxRow) {
  const invitationId = String((row.payload as Record<string, unknown>).invitationId ?? "");
  const inv = await db.query.voteInvitations.findFirst({ where: eq(schema.voteInvitations.id, invitationId) });
  if (!inv) return { status: "dead" as const, error: "Приглашение не найдено" };
  if (inv.sentAt) return { status: "done" as const, note: "уже отправлено" };
  if (inv.deliveryState === "no_mail") return { status: "done" as const, note: "участнику рассылка не отправляется" };

  const cycle = await db.query.cycles.findFirst({ where: eq(schema.cycles.id, inv.cycleId) });
  if (!cycle) return { status: "dead" as const, error: "Цикл не найден" };
  if (cycle.state !== "voting" || (cycle.closesAt && cycle.closesAt.getTime() < Date.now())) {
    await db.update(schema.voteInvitations).set({ deliveryState: "cancelled" }).where(eq(schema.voteInvitations.id, inv.id));
    return { status: "done" as const, note: "голосование уже закрыто — письмо не отправлялось" };
  }
  const [kase, member, org] = await Promise.all([
    db.query.cases.findFirst({ where: eq(schema.cases.id, cycle.caseId) }),
    db.query.users.findFirst({ where: eq(schema.users.id, inv.memberId) }),
    db.query.organizations.findFirst({ where: eq(schema.organizations.id, inv.organizationId) }),
  ]);
  if (!kase || !member || !org) return { status: "dead" as const, error: "Нет данных дела, участника или организации" };

  const account = await getPrimaryAccount(org.id);
  if (!account) return { status: "retry" as const, error: "Почта комиссии не подключена", delayMs: 10 * 60_000 };
  const adapter = getMailAdapter();
  const outgoingId = `svc-vote-${inv.id}`;

  try {
    // Повтор после сбоя: сначала ищем уже отправленное письмо, чтобы не продублировать.
    let sent = row.attempts > 1 ? await adapter.reconcileSent(account.id, outgoingId) : null;
    if (!sent) {
      const caseNo = formatBase(kase.number);
      const link = `${env.appUrl}/p/${inv.token}`;
      const name = [member.firstName, member.patronymic].filter(Boolean).join(" ") || member.fullName;
      const asg = await db.query.assignments.findFirst({ where: and(eq(schema.assignments.caseId, kase.id), eq(schema.assignments.kind, "initial"), ne(schema.assignments.state, "cancelled")), orderBy: desc(schema.assignments.createdAt) });
      const team = asg ? await db.query.users.findMany({ where: inArray(schema.users.id, [asg.executorId, ...((asg.coExecutorIds as string[] | null) ?? [])]) }) : [];
      const teamIds = asg ? [asg.executorId, ...((asg.coExecutorIds as string[] | null) ?? [])] : [];
      const teamNames = teamIds.map((id) => team.find((u) => u.id === id)).filter((u): u is NonNullable<typeof u> => !!u).map((u) => (kase.lang === "kk" ? u.fullNameKk || u.fullName : u.fullName));
      const executor = team.find((u) => u.id === asg?.executorId) ?? null;
      const t = inviteText({
        lang: kase.lang === "kk" ? "kk" : "ru",
        caseNo,
        applicant: kase.applicant,
        executor: kase.lang === "kk" ? executor?.fullNameKk || executor?.fullName : executor?.fullName,
        executors: teamNames,
        round: cycle.number,
        link,
        start: cycle.broadcastAt,
        until: cycle.broadcastAt && cycle.closesAt ? cycle.closesAt : null,
        hours: cycle.broadcastAt && cycle.closesAt ? Math.round((cycle.closesAt.getTime() - cycle.broadcastAt.getTime()) / 3600_000) : DEFAULT_VOTE_HOURS,
        orgName: kase.lang === "kk" ? org.nameKk ?? org.name : org.name,
        greetRu: `${salutationRu(member.patronymic)} ${name}!`,
        greetKk: `Құрметті ${member.addressKk || name}!`,
      });
      sent = await adapter.sendApprovedPackage(account.id, {
        from: org.officialSender,
        to: [member.email],
        cc: [],
        bcc: [],
        subject: t.subject,
        text: t.text,
        html: t.html,
        attachments: [],
        outgoingId,
      });
    }
    await db
      .update(schema.voteInvitations)
      .set({ sentAt: new Date(), deliveryState: "sent" })
      .where(and(eq(schema.voteInvitations.id, inv.id), isNull(schema.voteInvitations.sentAt)));
    return { status: "done" as const, note: `письмо ${sent.providerMessageId}` };
  } catch (e) {
    if (e instanceof MailAuthError) return { status: "retry" as const, error: e.message, delayMs: 30 * 60_000 };
    return { status: "retry" as const, error: (e as Error).message };
  }
}

export function registerVoteHandlers() {
  registerHandler("vote.invite", inviteHandler);
}
