import Link from "next/link";
import { requireUser, isChair } from "@/server/auth";
import { assignmentBoard, type BoardItem, type Stage } from "@/server/board";
import { formatBase } from "@/domain/numbering";
import { Badge, Empty, LinkButton, Notice, PageHeader, Section, fmtDate } from "@/components/ui";

export const metadata = { title: "Поручения" };
export const dynamic = "force-dynamic";

/**
 * Пульт председателя: весь маршрут обращения от поручения до заключения на одной странице.
 * Каждое дело стоит ровно на одном шаге, у каждой строки одна кнопка — следующее действие.
 * Сами действия (назначение, утверждение, голосование) выполняются в карточке дела,
 * где показаны материалы и подтверждения; здесь ничего не отправляется.
 */

const STAGES: { key: Stage; title: string; hint: string }[] = [
  { key: "assign", title: "Дать поручение", hint: "Выберите исполнителя, язык и срок. Письмо исполнителю не уходит, пока вы не утвердите текст на следующем шаге." },
  { key: "approve", title: "Утвердить и отправить поручение", hint: "Проверьте текст поручения и отправьте его исполнителю." },
  { key: "executor", title: "У исполнителя", hint: "Исполнитель готовит проект заключения. Проект придёт на почту комиссии и приобщится к делу сам." },
  { key: "review_draft", title: "Проверить проект", hint: "Проект получен. Одобрите его, чтобы перейти к голосованию, или верните на доработку." },
  { key: "open_vote", title: "Открыть голосование", hint: "Выберите материалы и срок, затем нажмите «Разослать всем»." },
  { key: "voting", title: "Идёт голосование", hint: "Следите, кто уже проголосовал. Закройте голосование, когда срок истёк или все проголосовали." },
  { key: "finish", title: "Итог и заключение", hint: "Утвердите окончательную редакцию, подпишите и направьте в РКА." },
];

export default async function AssignmentsPage() {
  const u = await requireUser();
  const staff = u.orgRoles.includes("chair") || u.orgRoles.includes("secretary");
  if (!staff) {
    return (
      <>
        <PageHeader title="Поручения" />
        <Notice tone="warn" title="Раздел доступен председателю и секретарю">
          Свои поручения исполнитель видит в разделе «Мои поручения», голосования — в разделе «Голосования».
        </Notice>
      </>
    );
  }
  const chair = isChair(u);
  const { items, done, inbox } = await assignmentBoard(u);
  const by = (s: Stage) => items.filter((i) => i.stage === s);
  const mine = items.filter((i) => i.chairAction).length;

  return (
    <>
      <PageHeader
        title="Поручения и голосования"
        lead={
          items.length
            ? chair
              ? mine
                ? `Ваших действий ждут обращения: ${mine}. Нажмите кнопку в строке, она откроет нужный шаг в карточке дела.`
                : "Сейчас ваших действий не требуется: обращения у исполнителей или на голосовании."
              : "Секретарь видит весь ход дел. Назначение, утверждение и голосование выполняет председатель."
            : "Действующих обращений нет. Начните новое обращение."
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {inbox > 0 && <LinkButton href="/inbox">Письма на разборе: {inbox}</LinkButton>}
            <LinkButton href="/assignments/new" variant="primary">
              Новое обращение
            </LinkButton>
          </div>
        }
      />

      <ol className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" aria-label="Шаги маршрута">
        {STAGES.map((s, i) => {
          const n = by(s.key).length;
          return (
            <li key={s.key}>
              <a href={`#${s.key}`} className={`block rounded-md border px-3 py-2 text-[13px] ${n ? "border-petrol/40 bg-surface text-ink" : "border-line bg-sunken text-ink-3"}`}>
                <span className="tnum text-ink-3">{i + 1}.</span> {s.title}
                <span className="mt-1 block text-[18px] font-medium tnum">{n}</span>
              </a>
            </li>
          );
        })}
      </ol>

      <Notice title="Как начать новое обращение">
        Если письмо РКА пришло на почту комиссии, откройте <Link className="text-petrol underline" href="/inbox">«Разбор почты»</Link> и зарегистрируйте его. Если письма на почте нет, нажмите{" "}
        <Link className="text-petrol underline" href="/assignments/new">«Новое обращение»</Link> и приложите файлы обращения. После регистрации обращение появится здесь в шаге 1.
      </Notice>

      {items.length === 0 ? (
        <div className="mt-6">
          <Empty title="Действующих обращений нет" action={<LinkButton href="/assignments/new" variant="primary">Новое обращение</LinkButton>}>
            Закрытых и направленных в РКА: {done}. Они в <Link className="text-petrol underline" href="/registry">реестре</Link>.
          </Empty>
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {STAGES.map((s, i) => {
            const list = by(s.key);
            if (!list.length) return null;
            return (
              <div key={s.key} id={s.key} className="scroll-mt-6">
                <Section title={`${i + 1}. ${s.title}`} aside={<Badge tone={list.some((x) => x.chairAction) ? "seal" : "neutral"}>{list.length}</Badge>}>
                  <p className="mb-3 text-[13.5px] text-ink-3">{s.hint}</p>
                  <ul className="divide-y divide-line">
                    {list.map((it) => (
                      <Row key={it.caseId} it={it} chair={chair} />
                    ))}
                  </ul>
                </Section>
              </div>
            );
          })}
          <p className="text-[13px] text-ink-3">
            Закрытых и направленных в РКА: {done}. Они в <Link className="text-petrol underline" href="/registry">реестре обращений</Link>.
          </p>
        </div>
      )}
    </>
  );
}

function Row({ it, chair }: { it: BoardItem; chair: boolean }) {
  const blocked = it.blockers.length > 0;
  return (
    <li className="py-3 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] text-ink">
            <Link href={`/cases/${it.caseId}`} className="hover:text-petrol">
              Дело <span className="doc-number">№{formatBase(it.number)}</span>
            </Link>
            , <span className="font-serif">{it.applicant}</span>
            {it.rkaNumber && <span className="text-ink-3"> · РКА № {it.rkaNumber}</span>}
          </p>
          {it.summary && <p className="mt-0.5 line-clamp-2 text-[13.5px] text-ink-2">{it.summary}</p>}
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-2">
            <span>{it.note}</span>
            {it.executors.length > 0 && <span className="text-ink-3">Исполнитель: {it.executors.join(", ")}</span>}
            {it.deadline && (
              <span className={it.overdue ? "text-bad" : "text-ink-3"}>
                Срок: {fmtDate(it.deadline)}
                {it.overdue ? " (просрочен)" : ""}
              </span>
            )}
            {it.votes && it.votes.broadcast && it.votes.closesAt && <span className="text-ink-3">До {fmtDate(it.votes.closesAt, true)}</span>}
          </p>
          {it.votes && it.votes.broadcast && (
            <div className="mt-2 h-1.5 max-w-xs overflow-hidden rounded-full bg-sunken">
              <div className="h-full bg-petrol" style={{ width: `${it.votes.total ? (it.votes.cast / it.votes.total) * 100 : 0}%` }} />
            </div>
          )}
          {blocked && (
            <ul className="mt-2 space-y-1 text-[13px] text-bad">
              {it.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
        </div>
        <LinkButton href={it.href} size="sm" variant={it.chairAction && chair ? "primary" : "secondary"}>
          {it.chairAction && !chair ? "Открыть" : it.cta}
        </LinkButton>
      </div>
    </li>
  );
}
