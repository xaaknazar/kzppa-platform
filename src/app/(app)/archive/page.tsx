import Link from "next/link";
import { requireUser } from "@/server/auth";
import { can } from "@/domain/acl";
import { archiveListFull, myArchiveParticipation } from "@/server/services/archive";
import { ARCHIVE_CHOICE_LABEL } from "@/domain/archive";
import { Badge, Empty, Notice, PageHeader, Section, fmtDate } from "@/components/ui";
import { formatBase } from "@/domain/numbering";

export const metadata = { title: "Архив голосований" };

/**
 * Архив голосований, проведённых до платформы.
 * Председатель видит все обращения с итогами и открывает подробную карточку.
 * Член Комиссии видит только обращения, в голосовании по которым участвовал, и свой голос.
 */
export default async function ArchivePage() {
  const u = await requireUser();
  if (!can(u.principal, "archive.read_own")) {
    return (
      <div className="max-w-[640px] pt-4">
        <Notice tone="warn" title="Нет доступа к архиву">
          Архив голосований доступен председателю и членам Комиссии.
        </Notice>
      </div>
    );
  }
  const full = await archiveListFull(u);
  const mine = await myArchiveParticipation(u);

  return (
    <>
      <PageHeader
        title="Архив голосований"
        lead={
          full
            ? "Голосования, которые Комиссия провела до перехода на платформу: заявитель, исполнитель, туры, голоса членов Комиссии, хронология и файлы."
            : "Голосования до перехода на платформу, в которых вы участвовали."
        }
      />

      <div className="space-y-6">
        {full && (
          <Section title="Все обращения" aside={<Badge tone="neutral">{full.length}</Badge>}>
            {full.length === 0 ? (
              <Empty title="Архив пока пуст">Прежние голосования появятся здесь после переноса из старой системы.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {full.map((r) => (
                  <li key={r.id}>
                    <Link href={`/archive/${r.id}`} className="group flex flex-wrap items-start gap-x-4 gap-y-1 py-3">
                      <span className="doc-number w-12 shrink-0 pt-0.5 text-[16px] text-ink-3">{formatBase(r.number)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-serif text-[15.5px] text-ink group-hover:text-petrol">{r.applicant}</span>
                        <span className="mt-0.5 block text-[13px] text-ink-3 tnum">
                          {r.executorName ? `Исполнитель: ${r.executorName}. ` : ""}
                          {r.rounds > 1 ? `Туров: ${r.rounds}. ` : ""}
                          {r.lastVoteAt ? `Голосование ${fmtDate(r.lastVoteAt)}. ` : ""}
                          {r.tally ? `За ${r.tally.for}, против ${r.tally.against}, воздержались ${r.tally.abstain}, не голосовали ${r.tally.none}.` : ""}
                        </span>
                      </span>
                      {r.decision ? <Badge tone="ok">{r.decision}</Badge> : <Badge tone="neutral">Итог не указан</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}

        <Section title={full ? "Моё участие" : "Голосования с вашим участием"} aside={<Badge tone="neutral">{mine.length}</Badge>}>
          {mine.length === 0 ? (
            <p className="text-[14px] text-ink-3">В архиве нет голосований с вашим участием.</p>
          ) : (
            <ul className="divide-y divide-line">
              {mine.map((r) => (
                <li key={`${r.caseId}:${r.roundNo}`} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-3">
                  <span className="doc-number w-12 shrink-0 pt-0.5 text-[16px] text-ink-3">{formatBase(r.number)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-serif text-[15.5px] text-ink">{r.applicant}</span>
                    <span className="mt-0.5 block text-[13px] text-ink-3 tnum">
                      {r.roundsTotal > 1 ? `Тур ${r.roundNo}. ` : ""}
                      {r.startedAt ? `Голосование ${fmtDate(r.startedAt)}.` : ""}
                    </span>
                  </span>
                  <Badge tone={r.choice === "none" ? "neutral" : "ok"}>
                    {r.choice === "none" ? "Вы были в составе, голос не подан" : `Ваш голос: ${ARCHIVE_CHOICE_LABEL[r.choice]}`}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}
