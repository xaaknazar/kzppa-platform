import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadUserById } from "./auth";
import { discussion } from "./queries";
import { VOTE_TOKEN_RE } from "./vote-token-re";

/**
 * Голосование по персональной ссылке без входа (практика Комиссии): ссылка из письма-приглашения
 * содержит случайный код приглашения (vote_invitations.token, 40 hex) и действует только для своего
 * участника и своего цикла. Голос пишется той же командой castVote от имени участника, с теми же
 * проверками состава, срока и единственности голоса.
 */
export { VOTE_TOKEN_RE };

export async function resolveVoteToken(token: string) {
  if (!VOTE_TOKEN_RE.test(token)) return null;
  const inv = await db.query.voteInvitations.findFirst({ where: eq(schema.voteInvitations.token, token) });
  if (!inv || inv.deliveryState === "revoked") return null;
  const user = await loadUserById(inv.memberId);
  if (!user || user.orgId !== inv.organizationId) return null;
  return { inv, user };
}

/** Данные страницы /p/[token]: обсуждение глазами участника и исполнитель дела. */
export async function voteTokenView(token: string) {
  const r = await resolveVoteToken(token);
  if (!r) return null;
  const d = await discussion(r.user, r.inv.cycleId);
  if (!d) return null;
  const asg = await db.query.assignments.findFirst({ where: and(eq(schema.assignments.caseId, d.kase.id), eq(schema.assignments.kind, "initial")), orderBy: desc(schema.assignments.createdAt) });
  const executor = asg ? await db.query.users.findFirst({ where: eq(schema.users.id, asg.executorId) }) : null;
  // Первое открытие ссылки — отдельное событие (не голос).
  if (!r.inv.openedAt) await db.update(schema.voteInvitations).set({ openedAt: new Date() }).where(eq(schema.voteInvitations.id, r.inv.id)).catch(() => undefined);
  return { ...d, inv: r.inv, user: r.user, executorName: executor?.fullName ?? null };
}
