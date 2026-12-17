import "server-only";
import { and, ne, desc, eq, inArray } from "drizzle-orm";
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
  const asg = await db.query.assignments.findFirst({ where: and(eq(schema.assignments.caseId, d.kase.id), eq(schema.assignments.kind, "initial"), ne(schema.assignments.state, "cancelled")), orderBy: desc(schema.assignments.createdAt) });
  const ids = asg ? [asg.executorId, ...((asg.coExecutorIds as string[] | null) ?? [])] : [];
  const team = ids.length ? await db.query.users.findMany({ where: inArray(schema.users.id, ids) }) : [];
  const names = ids.map((id) => team.find((u) => u.id === id)?.fullName).filter(Boolean) as string[];
  // Первое открытие ссылки — отдельное событие (не голос).
  if (!r.inv.openedAt) await db.update(schema.voteInvitations).set({ openedAt: new Date() }).where(eq(schema.voteInvitations.id, r.inv.id)).catch(() => undefined);
  return { ...d, inv: r.inv, user: r.user, executorName: names.length ? names.join(", ") : null, executorCount: names.length };
}
