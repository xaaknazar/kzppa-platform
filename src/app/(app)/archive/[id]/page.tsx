import Link from "next/link";
import { requireUser } from "@/server/auth";
import { archiveCaseFull } from "@/server/services/archive";
import { ARCHIVE_CHOICE_LABEL, ARCHIVE_FILE_KIND_LABEL, type ArchiveChoice, type ArchiveFileKind, type ArchiveTally } from "@/domain/archive";
import { Badge, KV, Notice, PageHeader, Section, fmtDate, fmtSize } from "@/components/ui";
import { formatBase } from "@/domain/numbering";

export const metadata = { title: "Архив: обращение" };

const CHOICE_TONE: Record<ArchiveChoice, "ok" | "bad" | "neutral" | "warn"> = { for: "ok", against: "bad", abstain: "warn", none: "neutral" };

/** Подробная карточка архивного обращения — только председатель. */
export default async function ArchiveCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const u = await requireUser();
  const d = await archiveCaseFull(u, id);
  if (!d) {
    return (
      <div className="max-w-[640px] pt-4">
        <Notice tone="warn" title="Нет доступа к этой карточке">
          Подробности архивных голосований доступны председателю Комиссии.
        </Notice>
        <p className="mt-4">
          <Link href="/archive" className="text-[14px] text-petrol hover:underline">
            Вернуться в архив
          </Link>
        </p>
      </div>
    );
  }
  const { kase, rounds, events, files } = d;

  return (
    <>
      <PageHeader
        serif
        title={
          <>
            Архив, обращение <span className="doc-number">№{formatBase(kase.number)}</span>
          </>
        }
        lead={
          <>
            Адвокат <span className="font-serif text-ink">{kase.applicant}</span>. {kase.year} год.
          </>
        }
        actions={kase.decision ? <Badge tone="ok">{kase.decision}</Badge> : undefined}
      />

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <Section title="Обращение">
            <KV
              items={[
                ["Заявитель", kase.applicant],
                ["Коллегия", kase.collegium],
                ["Письмо РКА", kase.rkaNumber ? `№${kase.rkaNumber}${kase.rkaDate ? ` от ${fmtDate(kase.rkaDate)}` : ""}` : fmtDate(kase.rkaDate)],
                ["Поступило", fmtDate(kase.receivedAt, true)],
                ["Исполнитель", kase.executorName],
                ["Заключение", kase.conclusionNumber ? `№${kase.conclusionNumber}${kase.conclusionDate ? ` от ${fmtDate(kase.conclusionDate)}` : ""}` : fmtDate(kase.conclusionDate)],
                ["Решение", kase.decision],
                ["Меры", kase.measures],
              ]}
            />
            {kase.summary && <p className="mt-4 whitespace-pre-line text-[14px] leading-relaxed text-ink-2">{kase.summary}</p>}
            {kase.notes && <p className="mt-3 whitespace-pre-line text-[13.5px] text-ink-3">{kase.notes}</p>}
          </Section>

          {rounds.map((r) => {
            const t = r.tally as ArchiveTally;
            return (
              <Section
                key={r.id}
                title={rounds.length > 1 ? `Голосование, тур ${r.roundNo}` : "Голосование"}
                aside={r.decision ? <Badge tone="ok">{r.decision}</Badge> : undefined}
              >
                <p className="mb-3 text-[13.5px] text-ink-3 tnum">
                  {r.startedAt ? `Начало ${fmtDate(r.startedAt, true)}. ` : ""}
                  {r.endsAt ? `Окончание ${fmtDate(r.endsAt, true)}. ` : ""}
                  {r.closedAt && r.closedAt.getTime() !== r.endsAt?.getTime() ? `Закрыто ${fmtDate(r.closedAt, true)}. ` : ""}
                  {t ? `В составе ${t.invited}, проголосовали ${t.voted}: за ${t.for}, против ${t.against}, воздержались ${t.abstain}.` : ""}
                </p>
                {r.votes.length === 0 ? (
                  <p className="text-[14px] text-ink-3">Голоса не перенесены.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {r.votes.map((v) => (
                      <li key={v.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-2.5">
                        <span className="min-w-0 flex-1">
                          <span className="block text-[14px] text-ink">{v.memberName}</span>
                          {(v.castAt || v.comment) && (
                            <span className="mt-0.5 block text-[12.5px] text-ink-3 tnum">
                              {v.castAt ? fmtDate(v.castAt, true) : ""}
                              {v.castAt && v.comment ? ". " : ""}
                              {v.comment}
                            </span>
                          )}
                        </span>
                        <Badge tone={CHOICE_TONE[v.choice as ArchiveChoice] ?? "neutral"}>{ARCHIVE_CHOICE_LABEL[v.choice as ArchiveChoice] ?? v.choice}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
                {r.notes && <p className="mt-3 whitespace-pre-line text-[13.5px] text-ink-3">{r.notes}</p>}
              </Section>
            );
          })}
        </div>

        <div className="space-y-6">
          <Section title="Файлы" aside={<Badge tone="neutral">{files.length}</Badge>}>
            {files.length === 0 ? (
              <p className="text-[14px] text-ink-3">Файлы не перенесены.</p>
            ) : (
              <ul className="space-y-2.5">
                {files.map((f) => (
                  <li key={f.id}>
                    <a href={`/api/archive/files/${f.id}?inline=1`} className="text-[14px] text-petrol hover:underline">
                      {f.title}
                    </a>
                    <span className="block text-[12.5px] text-ink-3">
                      {ARCHIVE_FILE_KIND_LABEL[f.kind as ArchiveFileKind] ?? f.kind}, {fmtSize(f.size)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Хронология">
            {events.length === 0 ? (
              <p className="text-[14px] text-ink-3">События не перенесены.</p>
            ) : (
              <ol className="space-y-3 border-l border-line pl-4">
                {events.map((e) => (
                  <li key={e.id}>
                    <span className="block text-[12.5px] text-ink-3 tnum">{e.at ? fmtDate(e.at, true) : "Дата не указана"}</span>
                    <span className="block text-[14px] text-ink">{e.title}</span>
                    {(e.detail || e.actorLabel) && (
                      <span className="block whitespace-pre-line text-[13px] text-ink-2">
                        {e.actorLabel ? `${e.actorLabel}. ` : ""}
                        {e.detail}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Section>

          <p className="text-[12.5px] text-ink-4">
            Перенесено {fmtDate(kase.importedAt, true)}. Источник: {kase.source}.
          </p>
        </div>
      </div>
    </>
  );
}
