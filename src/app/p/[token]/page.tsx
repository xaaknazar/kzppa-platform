import { opensInline } from "@/domain/materials";
import type { Metadata } from "next";
import { Emblem } from "@/components/shell";
import { formatBase } from "@/domain/numbering";
import { voteTokenView } from "@/server/vote-token";
import { TokenVoteForm } from "./vote-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Голосование Комиссии РКА",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

const fmt = (d: Date | null) => (d ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Almaty", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d) : null);

const T = {
  ru: {
    title: "Голосование Комиссии РКА",
    sub: "Комиссия по защите профессиональных прав адвокатов",
    bad: "Ссылка недействительна. Используйте ссылку из последнего письма Комиссии.",
    no: "Обращение №",
    head: (a: string) => `Заключение Комиссии по обращению адвоката ${a}`,
    exec: "Исполнитель",
    execMany: "Исполнители",
    voter: "Голосует",
    draft: "Открыть проект заключения",
    mats: "Материалы обращения",
    until: (d: string) => `Голосование открыто до ${d} (время Алматы).`,
    pending: "Срок голосования — 24 часа с момента рассылки всем членам Комиссии.",
    personal: "Ссылка персональная — не пересылайте её другим.",
    round: (n: number) => `${n}-й тур`,
  },
  kk: {
    title: "РАА Комиссиясының дауыс беруі",
    sub: "Адвокаттардың кәсіби құқықтарын қорғау жөніндегі комиссия",
    bad: "Сілтеме жарамсыз. Комиссияның соңғы хатындағы сілтемені пайдаланыңыз.",
    no: "Өтініш №",
    head: (a: string) => `Адвокат ${a} өтініші бойынша Комиссия қорытындысы`,
    exec: "Орындаушы",
    execMany: "Орындаушылар",
    voter: "Дауыс беруші",
    draft: "Қорытынды жобасын ашу",
    mats: "Өтініш материалдары",
    until: (d: string) => `Дауыс беру ${d} дейін ашық (Алматы уақыты).`,
    pending: "Дауыс беру мерзімі — барлық мүшелерге жіберілген сәттен бастап 24 сағат.",
    personal: "Сілтеме жеке — оны басқаларға жібермеңіз.",
    round: (n: number) => `${n}-тур`,
  },
};

/** Персональная страница голосования без входа (как в практике Комиссии). */
export default async function TokenVotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const v = await voteTokenView(decodeURIComponent(token));
  const lang = v?.kase.lang === "kk" ? "kk" : "ru";
  const t = T[lang];
  const draftId = (v?.cycle.frozenManifest as { draft: { versionId: string } } | null)?.draft.versionId;
  const draft = v?.docs.find((x) => x.v.id === draftId);
  const materials = v?.docs.filter((x) => x.v.id !== draftId) ?? [];
  const open = !!v && v.cycle.state === "voting" && !!v.cycle.closesAt && v.cycle.closesAt.getTime() > Date.now();
  const file = (id: string, pdf: boolean) => `/api/p/${encodeURIComponent(token)}/files/${id}${pdf ? "?inline=1" : ""}`;

  return (
    <main className="min-h-dvh bg-paper px-4 py-8">
      <div className="mx-auto w-full max-w-[560px]">
        <div className="mb-6 flex items-center gap-3">
          <Emblem className="size-10" />
          <div>
            <p className="font-serif text-[18px] leading-tight text-ink">{t.title}</p>
            <p className="text-[12.5px] text-ink-3">{t.sub}</p>
          </div>
        </div>
        <div className="rounded-xl border border-line bg-surface p-5 shadow-sm sm:p-6">
          {!v ? (
            <p className="text-[15px] text-ink-2">{t.bad}</p>
          ) : (
            <>
              <p className="text-[13px] uppercase tracking-wide text-ink-3">
                {t.no}
                {formatBase(v.kase.number)}
                {v.cycle.number > 1 ? ` · ${t.round(v.cycle.number)}` : ""}
              </p>
              <h1 className="mt-1 text-[19px] font-semibold leading-snug text-ink">{t.head(v.kase.applicant.replace(/\.+$/, ""))}</h1>
              {v.executorName && <p className="mt-1 text-[14px] text-ink-2">{v.executorCount > 1 ? t.execMany : t.exec} — {v.executorName}</p>}
              <p className="mt-4 text-[14.5px] text-ink-2">
                {t.voter}: <b className="text-ink">{v.user.fullName}</b>
              </p>
              <div className="mt-4 grid gap-2">
                {draft && (
                  <a href={file(draft.v.id, draft.v.format === "pdf")} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-lg border border-petrol px-3 text-center text-[15px] font-medium text-petrol">
                    {t.draft}
                  </a>
                )}
                {materials.length > 0 && (
                  <details className="rounded-lg border border-line-strong">
                    <summary className="flex min-h-11 cursor-pointer items-center justify-center px-3 text-[15px] text-ink">{t.mats} ({materials.length})</summary>
                    <ul className="divide-y divide-line border-t border-line text-[14px]">
                      {materials.map((m) => (
                        <li key={m.v.id}>
                          <a className="block px-4 py-2.5 text-petrol hover:underline" href={file(m.v.id, opensInline(m.v.filename))} target="_blank" rel="noopener noreferrer">
                            {m.v.filename ?? m.d.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
              <p className="mt-4 text-[13px] text-ink-3">
                {v.cycle.broadcastAt && v.cycle.closesAt ? t.until(fmt(v.cycle.closesAt)!) : t.pending} {t.personal}
              </p>
              <div className="mt-5 border-t border-line pt-5">
                <TokenVoteForm token={decodeURIComponent(token)} lang={lang} open={open} voted={(v.myVote?.choice as "for" | "against" | "abstain" | undefined) ?? null} />
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
