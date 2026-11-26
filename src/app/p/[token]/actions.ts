"use server";

import * as cyc from "@/server/services/cycles";
import { resolveVoteToken } from "@/server/vote-token";
import type { VoteChoice } from "@/domain/types";

/** Голос по персональной ссылке: участник определяется кодом приглашения, проверки — как при входе. */
export async function castVoteByTokenAction(input: { token: string; choice: VoteChoice; comment?: string; idempotencyKey: string }) {
  const r = await resolveVoteToken(input.token);
  if (!r) return { ok: false as const, error: "Ссылка недействительна. Используйте ссылку из последнего письма Комиссии." };
  const res = await cyc.castVote(r.user, { cycleId: r.inv.cycleId, choice: input.choice, comment: input.comment, idempotencyKey: input.idempotencyKey });
  return res.ok ? { ok: true as const } : { ok: false as const, error: res.error };
}
