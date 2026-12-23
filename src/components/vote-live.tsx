import { Badge, Section, fmtDate } from "@/components/ui";
import { LiveRefresh } from "@/components/live-refresh";
import { quorumRuleProblem, tally, type DecisionRule, type QuorumRule } from "@/domain/quorum";
import type { VoteChoice } from "@/domain/types";

const CHOICE: Record<string, string> = { for: "За", against: "Против", abstain: "Воздержался" };
const tone = (c: string) => (c === "for" ? "ok" : c === "against" ? "bad" : "neutral") as "ok" | "bad" | "neutral";

export interface VoteLiveProps {
  title?: React.ReactNode;
  cycle: { eligibleSnapshot: unknown; quorumRule: unknown; recused?: unknown; decisionRule: unknown; closesAt: Date | null; broadcastAt: Date | null };
  chairId: string | null;
  votes: { memberId: string; choice: string; castAt: Date }[];
  invitations: { memberId: string; sentAt: Date | null; openedAt: Date | null; deliveryState: string }[];
}

function left(closesAt: Date | null) {
  if (!closesAt) return "срок не установлен";
  const min = Math.floor((closesAt.getTime() - Date.now()) / 60_000);
  if (min <= 0) return "срок истёк";
  return `осталось ${min >= 60 ? `${Math.floor(min / 60)} ч ` : ""}${min % 60} мин`;
}

/** Живой ход голосования для председателя: итог, кто проголосовал и кто ещё нет. */
export function VoteLive({ title = "Ход голосования", cycle, chairId, votes, invitations }: VoteLiveProps) {
  const snap = (cycle.eligibleSnapshot as { userId: string; fullName: string }[] | null) ?? [];
  const t = tally({
    eligibleMemberIds: snap.map((m) => m.userId),
    recusedMemberIds: (cycle.recused as string[] | null) ?? [],
    votes: votes.map((v) => ({ memberId: v.memberId, choice: v.choice as VoteChoice })),
    quorumRule: cycle.quorumRule as QuorumRule,
    decisionRule: cycle.decisionRule as DecisionRule,
    chairMemberId: chairId,
  });
  const ruleProblem = quorumRuleProblem(cycle.quorumRule as QuorumRule | null, t.composition);
  const quorum = ruleProblem
    ? "кворум не рассчитан"
    : t.quorumReached
      ? `кворум есть (нужно ${t.quorumRequired}, участвуют ${t.participated})`
      : `до кворума не хватает ${t.quorumRequired - t.participated} (нужно ${t.quorumRequired})`;
  const nameOf = new Map(snap.map((m) => [m.userId, m.fullName]));
  const inv = new Map(invitations.map((i) => [i.memberId, i]));
  const voted = [...votes].sort((a, b) => b.castAt.getTime() - a.castAt.getTime());
  const votedIds = new Set(votes.map((v) => v.memberId));
  const waiting = snap.filter((m) => !votedIds.has(m.userId)).sort((a, b) => a.fullName.localeCompare(b.fullName, "ru"));
  const status = (id: string) => {
    const i = inv.get(id);
    if (i?.openedAt) return `открыл ссылку ${fmtDate(i.openedAt, true)}`;
    if (i?.sentAt) return "письмо отправлено, ссылку не открывал";
    if (i?.deliveryState === "no_mail") return "без рассылки";
    return cycle.broadcastAt ? "письмо ещё не ушло" : "письмо уйдёт после «Разослать всем»";
  };
  const tiles: [string, number, string][] = [
    ["За", t.for, "text-ok"],
    ["Против", t.against, "text-bad"],
    ["Воздержались", t.abstain, "text-ink"],
    ["Не голосовали", waiting.length, "text-warn"],
  ];
  return (
    <Section title={title} aside={<LiveRefresh at={new Date().toISOString()} />}>
      <p className="text-[15px] text-ink tnum">
        Проголосовали <b>{votes.length} из {snap.length}</b>
        <span className="text-ink-3"> · {quorum} · {left(cycle.closesAt)}{cycle.closesAt ? ` (до ${fmtDate(cycle.closesAt, true)})` : ""}</span>
      </p>
      {ruleProblem && <p className="mt-1 text-[13px] text-bad">{ruleProblem} Голоса учитываются, кворум появится после исправления правила.</p>}
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-sunken">
        <div className="h-full bg-petrol" style={{ width: `${snap.length ? (votes.length / snap.length) * 100 : 0}%` }} />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(([label, n, cls]) => (
          <div key={label} className="rounded-md border border-line px-3 py-2">
            <dt className="text-[12.5px] text-ink-3">{label}</dt>
            <dd className={`text-[22px] font-semibold tnum ${cls}`}>{n}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5 grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="text-[13.5px] font-medium text-ink">Не проголосовали — {waiting.length}</h3>
          <ul className="mt-1 max-h-96 divide-y divide-line overflow-y-auto pr-2">
            {waiting.map((m) => (
              <li key={m.userId} className="py-1.5">
                <span className="block text-[13.5px] text-ink">{m.fullName}</span>
                <span className="block text-[12.5px] text-ink-3">{status(m.userId)}</span>
              </li>
            ))}
            {!waiting.length && <li className="py-1.5 text-[13.5px] text-ink-3">Проголосовали все</li>}
          </ul>
        </div>
        <div>
          <h3 className="text-[13.5px] font-medium text-ink">Проголосовали — {voted.length}</h3>
          <ul className="mt-1 max-h-96 divide-y divide-line overflow-y-auto pr-2">
            {voted.map((v) => (
              <li key={v.memberId} className="flex items-start justify-between gap-3 py-1.5">
                <span>
                  <span className="block text-[13.5px] text-ink">{nameOf.get(v.memberId) ?? "—"}</span>
                  <span className="block text-[12.5px] text-ink-3 tnum">{fmtDate(v.castAt, true)}</span>
                </span>
                <Badge tone={tone(v.choice)}>{CHOICE[v.choice] ?? v.choice}</Badge>
              </li>
            ))}
            {!voted.length && <li className="py-1.5 text-[13.5px] text-ink-3">Пока никто</li>}
          </ul>
        </div>
      </div>
    </Section>
  );
}
