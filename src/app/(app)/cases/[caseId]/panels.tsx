"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  approveAssignmentAction,
  approveFinalAction,
  approvePackageAction,
  assignExecutorAction,
  chooseFinalRouteAction,
  broadcastVotingAction,
  closeVotingAction,
  editAssignmentLetterAction,
  openVotingAction,
  preapproveAction,
  preparePdfAction,
  prepareRkaPackageAction,
  cancelAssignmentAction,
  returnToInboxAction,
  changeExecutorsAction,
  rejectPackageAction,
  resolveUnknownSendAction,
  startNewRoundAction,
  correctQuorumAction,
  resubmitAssignmentAction,
  sendPackagePreviewAction,
  updateCaseFieldsAction,
  updatePackageFilesAction,
  type ActionResult,
} from "@/app/actions";
import { resumeSigningAction, signingStatusAction, startSigexAuthAction, startSigningAction } from "./sign-actions";
import { Badge, Button, Field, Hash, Input, Notice, Section, Select, Textarea } from "@/components/ui";
import { ExecutorPicker, type PickerMember } from "@/components/executor-picker";

/* Общий помощник: выполнить действие, показать ошибку, обновить данные. */
function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<ActionResult<unknown> | { ok: boolean; error?: string }>, onOk?: () => void) =>
    start(async () => {
      setError(null);
      try {
        const r = await fn();
        if (!r.ok) setError((r as { error?: string }).error ?? "Действие не выполнено");
        else {
          onOk?.();
          router.refresh();
        }
      } catch {
        setError("Не удалось выполнить действие: нет связи с сервером. Повторите.");
      }
    });
  return { pending, error, run, setError };
}

const useKey = () => useMemo(() => crypto.randomUUID(), []);

function Err({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="mt-3 rounded-md bg-bad-50 px-3 py-2 text-[13.5px] text-bad">
      {error}
    </p>
  ) : null;
}

function addDays(n: number) {
  const d = new Date(Date.now() + n * 86400_000);
  return d.toISOString().slice(0, 10);
}

/* ───────── Назначение исполнителя (ACL-03, FLOW-01) ───────── */

type Member = PickerMember;

export function AssignForm({ caseId, lang, blocked, members, suggestedId }: { caseId: string; lang: "ru" | "kk" | null; blocked: boolean; members: Member[]; suggestedId?: string | null }) {
  const { pending, error, run } = useAction();
  const key = useKey();
  const [selected, setSelected] = useState<string[]>([]);
  const [lead, setLead] = useState("");
  // Практика Комиссии: проект заключения — в течение недели после поручения.
  const [deadline, setDeadline] = useState(addDays(7));
  const [task, setTask] = useState("изучить материалы обращения и подготовить проект заключения Комиссии");
  const [l, setL] = useState<"ru" | "kk" | "">(lang ?? "");
  const co = selected.filter((x) => x !== lead);
  return (
    <Section title="Кому поручить">
      {blocked && <Notice tone="bad" title="Поручить пока нельзя: не все вложения письма РКА сохранены">Откройте вкладку «Поступление» и дождитесь загрузки или исключите недоступный файл с основанием.</Notice>}
      <ExecutorPicker members={members} selected={selected} lead={lead} onChange={(s, ld) => { setSelected(s); setLead(ld); }} disabled={blocked} suggestedId={suggestedId} />
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Срок подготовки проекта" hint="По умолчанию 7 дней; не позднее 15 рабочих дней (п. 27 Положения)">
          <Input type="date" value={deadline} min={addDays(0)} onChange={(e) => setDeadline(e.target.value)} disabled={blocked} />
        </Field>
        <Field label="Язык письма" hint={lang ? "По языку обращения" : "Язык обращения не определён — выберите"}>
          <Select value={l} onChange={(e) => setL(e.target.value as "ru" | "kk")} disabled={blocked}>
            <option value="">Выберите язык</option>
            <option value="ru">Русский</option>
            <option value="kk">Қазақша</option>
          </Select>
        </Field>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-[13px] text-petrol">Предмет поручения</summary>
        <div className="mt-2"><Textarea rows={2} value={task} onChange={(e) => setTask(e.target.value)} disabled={blocked} /></div>
      </details>
      <Err error={error} />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button disabled={blocked || pending || !lead || !l || !deadline} onClick={() => run(() => assignExecutorAction({ caseId, executorId: lead, coExecutorIds: co, deadline, task, lang: l || null, idempotencyKey: key }))}>
          {pending ? "Готовим поручение…" : selected.length > 1 ? `Поручить ${selected.length} исполнителям` : "Поручить"}
        </Button>
        <span className="text-[12.5px] text-ink-3">Письмо исполнителю пока не уйдёт: вы увидите текст и отправите его сами.</span>
      </div>
    </Section>
  );
}

/**
 * Текущие исполнители дела и их изменение: заменить ответственного, добавить или убрать
 * соисполнителей (коллективное поручение), либо отменить поручение и выбрать заново.
 */
export function ExecutorsCard(p: { caseId: string; assignmentId: string; team: { id: string; name: string }[]; members: Member[]; deadline: string | null; letterSent: boolean; locked?: string | null }) {
  const { pending, error, run } = useAction();
  const key = useKey();
  const [open, setOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [selected, setSelected] = useState<string[]>(p.team.map((t) => t.id));
  const [lead, setLead] = useState(p.team[0]?.id ?? "");
  const [deadline, setDeadline] = useState(p.deadline && p.deadline >= addDays(0) ? p.deadline : addDays(7));
  const co = selected.filter((x) => x !== lead);
  const same = selected.length === p.team.length && lead === p.team[0]?.id && selected.every((x) => p.team.some((t) => t.id === x));
  return (
    <Section
      title={p.team.length > 1 ? "Исполнители (коллективное поручение)" : "Исполнитель"}
      aside={
        !open && !p.locked ? (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Изменить исполнителей</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(true)}>Отменить поручение</Button>
          </div>
        ) : null
      }
    >
      <ul className="space-y-1 text-[14px] text-ink">
        {p.team.map((t, i) => (
          <li key={t.id}>
            {t.name}
            {p.team.length > 1 && i === 0 && <span className="ml-2 text-[12.5px] text-ink-3">ответственный</span>}
          </li>
        ))}
      </ul>
      {p.locked && <p className="mt-2 text-[12.5px] text-ink-3">{p.locked}</p>}
      {confirmCancel && (
        <div className="mt-4 rounded-md border border-bad/30 bg-bad-50 p-3">
          <p className="text-[13.5px] text-ink">
            Поручение будет отменено, доступ исполнителей к делу закрыт, и дело вернётся к шагу «Кому поручить».
            {p.letterSent ? " Письмо уже было отправлено исполнителю — при необходимости предупредите его." : " Письмо исполнителю не отправлялось."}
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="danger" disabled={pending} onClick={() => run(() => cancelAssignmentAction({ assignmentId: p.assignmentId, caseId: p.caseId }), () => setConfirmCancel(false))}>
              {pending ? "Отменяем…" : "Да, отменить поручение"}
            </Button>
            <Button variant="ghost" onClick={() => setConfirmCancel(false)}>Не отменять</Button>
          </div>
        </div>
      )}
      {open && (
        <div className="mt-4">
          <ExecutorPicker members={p.members} selected={selected} lead={lead} onChange={(s, ld) => { setSelected(s); setLead(ld); }} />
          <div className="mt-4 max-w-xs">
            <Field label="Срок подготовки проекта"><Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Field>
          </div>
          <p className="mt-3 text-[12.5px] text-ink-3">
            {p.letterSent
              ? "Прежнее поручение будет отменено; новой команде подготовится письмо — вы проверите и отправите его. Выбывшие потеряют доступ к делу."
              : "Письмо ещё не отправлялось: текст пересоберётся на новых исполнителей и снова будет ждать вашей проверки."}
          </p>
          <div className="mt-3 flex gap-2">
            <Button disabled={pending || !lead || same} onClick={() => run(() => changeExecutorsAction({ assignmentId: p.assignmentId, executorId: lead, coExecutorIds: co, deadline, idempotencyKey: key, caseId: p.caseId }), () => setOpen(false))}>
              {pending ? "Сохраняем…" : "Сохранить исполнителей"}
            </Button>
            <Button variant="ghost" onClick={() => { setOpen(false); setSelected(p.team.map((t) => t.id)); setLead(p.team[0]?.id ?? ""); }}>Отмена</Button>
          </div>
        </div>
      )}
      <Err error={error} />
    </Section>
  );
}

/* ───────── Утверждение поручения (BR-04, FLOW-10, OUT-04) ───────── */

export function AssignmentReview({ caseId, assignment: a }: { caseId: string; assignment: { id: string; version: number; subject: string; text: string; hash: string; to: string; lang: string; deadline: string; link: string; materials: number } }) {
  const { pending, error, run } = useAction();
  const key = useKey();
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(a.subject);
  const [text, setText] = useState(a.text);
  return (
    <div className="rounded-lg border border-seal/40 bg-seal-50/40 p-4">
      <dl className="grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-3">
        <div><dt className="text-ink-3">Кому</dt><dd className="break-words text-ink">{a.to}</dd></div>
        <div><dt className="text-ink-3">Срок</dt><dd className="text-ink tnum">{new Date(`${a.deadline}T00:00:00+05:00`).toLocaleDateString("ru-RU")}</dd></div>
        <div><dt className="text-ink-3">Язык</dt><dd className="text-ink">{a.lang === "kk" ? "Қазақша" : "Русский"}</dd></div>
      </dl>
      {editing ? (
        <div className="mt-4 space-y-3">
          <Field label="Тема"><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
          <Field label="Текст письма"><Textarea rows={16} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <div className="flex gap-2">
            <Button disabled={pending} onClick={() => run(() => editAssignmentLetterAction({ assignmentId: a.id, expectedVersion: a.version, subject, text, caseId }), () => setEditing(false))}>
              {pending ? "Сохраняем…" : "Сохранить текст"}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>Отменить правку</Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 rounded-md border border-line bg-surface p-4">
          <p className="text-[13.5px] font-medium text-ink">{a.subject}</p>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-[14px] leading-relaxed text-ink-2">{a.text}</pre>
        </div>
      )}
      <Err error={error} />
      {!editing && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="seal" disabled={pending} onClick={() => run(() => approveAssignmentAction({ assignmentId: a.id, shownHash: a.hash, idempotencyKey: key, caseId }))}>
            {pending ? "Отправляем…" : "Утвердить и отправить исполнителю"}
          </Button>
          <Button variant="secondary" onClick={() => setEditing(true)}>Изменить текст</Button>
        </div>
      )}
      <p className="mt-3 text-[12.5px] text-ink-3">Сменить исполнителей или отказаться от поручения — в блоке «Исполнитель» выше.</p>
    </div>
  );
}

export function ResubmitButton({ caseId, assignmentId }: { caseId: string; assignmentId: string }) {
  const { pending, error, run } = useAction();
  return (
    <>
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => resubmitAssignmentAction({ assignmentId, caseId }))}>Вернуть на утверждение</Button>
      <Err error={error} />
    </>
  );
}

/* ───────── Поля D, F и язык (CASE-07) ───────── */

export function CaseFieldsEditor(p: { caseId: string; version: number; collegium: string | null; collegiumCandidates: string[]; collegiumSource: string | null; summary: string | null; summarySource: string | null; summaryMachine: boolean; lang: "ru" | "kk" | null; applicant: string; rkaNumber: string | null; rkaDate: string | null }) {
  const { pending, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [applicant, setApplicant] = useState(p.applicant);
  const [rkaNumber, setRkaNumber] = useState(p.rkaNumber ?? "");
  const [rkaDate, setRkaDate] = useState(p.rkaDate ?? "");
  const [collegium, setCollegium] = useState(p.collegium ?? "");
  const [summary, setSummary] = useState(p.summary ?? "");
  const [lang, setLang] = useState(p.lang ?? "");
  return (
    <Section
      title="Сведения для реестра"
      aside={!open && <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Изменить</Button>}
    >
      {!open ? (
        <dl className="grid gap-3 text-[14px] sm:grid-cols-2">
          <div><dt className="text-[12.5px] text-ink-3">Заявитель</dt><dd className="text-ink">{p.applicant}</dd></div>
          <div><dt className="text-[12.5px] text-ink-3">Письмо РКА</dt><dd className="text-ink">{p.rkaNumber ? `№ ${p.rkaNumber}` : "—"}{p.rkaDate ? ` от ${new Date(`${p.rkaDate}T00:00:00+05:00`).toLocaleDateString("ru-RU")}` : ""}</dd></div>
          <div className="sm:col-span-2">
            <dt className="text-[12.5px] text-ink-3">Регион / коллегия</dt>
            <dd className="text-ink">{p.collegium ?? <Badge tone="warn">Требует проверки{p.collegiumCandidates.length ? `: ${p.collegiumCandidates.join("; ")}` : ""}</Badge>}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-[12.5px] text-ink-3">Краткое содержание {p.summaryMachine && <Badge className="ml-1">машинный проект</Badge>}</dt>
            <dd className="text-ink">{p.summary ?? "—"}</dd>
          </div>
        </dl>
      ) : (
        <div className="space-y-4">
          <Field label="Заявитель" hint="Прежнее написание сохранится: письма с ним по-прежнему попадут в это дело"><Input value={applicant} onChange={(e) => setApplicant(e.target.value)} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Номер письма РКА" hint="Например, 04-01/1351"><Input value={rkaNumber} onChange={(e) => setRkaNumber(e.target.value)} /></Field>
            <Field label="Дата письма РКА"><Input type="date" value={rkaDate} onChange={(e) => setRkaDate(e.target.value)} /></Field>
          </div>
          <Field label="Регион / коллегия заявителя" hint="Город в подписи письма РКА не является коллегией заявителя">
            <Input value={collegium} onChange={(e) => setCollegium(e.target.value)} />
          </Field>
          {p.collegiumCandidates.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {p.collegiumCandidates.map((c) => (
                <button key={c} type="button" onClick={() => setCollegium(c)} className="rounded border border-line px-2 py-1 text-[12.5px] text-ink-2 hover:border-petrol">
                  {c}
                </button>
              ))}
            </div>
          )}
          <Field label="Краткое содержание"><Textarea rows={4} value={summary} onChange={(e) => setSummary(e.target.value)} /></Field>
          <Field label="Язык обращения" hint="Определяет язык поручения и сопроводительного письма">
            <Select value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="">Не определён</option>
              <option value="ru">Русский</option>
              <option value="kk">Қазақша</option>
            </Select>
          </Field>
          <Err error={error} />
          <div className="flex gap-2">
            <Button
              disabled={pending || !applicant.trim()}
              onClick={() =>
                run(
                  () =>
                    updateCaseFieldsAction({
                      caseId: p.caseId,
                      expectedVersion: p.version,
                      ...(applicant.trim() !== p.applicant ? { applicant: applicant.trim() } : {}),
                      ...(rkaNumber !== (p.rkaNumber ?? "") ? { rkaNumber: rkaNumber || null } : {}),
                      ...(rkaDate !== (p.rkaDate ?? "") ? { rkaDate: rkaDate || null } : {}),
                      ...(collegium !== (p.collegium ?? "") ? { collegium: collegium || null } : {}),
                      ...(summary !== (p.summary ?? "") ? { summary: summary || null } : {}),
                      ...(lang !== (p.lang ?? "") ? { lang: (lang || null) as "ru" | "kk" | null } : {}),
                    }),
                  () => setOpen(false),
                )
              }
            >
              {pending ? "Сохраняем…" : "Сохранить"}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>Отменить</Button>
          </div>
          <p className="text-[12.5px] text-ink-3">Ручные правки сохраняются и не перезаписываются автоматической обработкой.</p>
        </div>
      )}
    </Section>
  );
}

/** «Вернуть в разбор почты»: ошибочная регистрация, письмо снова ждёт решения в «Разборе почты». */
export function ReturnToInboxPanel({ caseId, number }: { caseId: string; number: string }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      {!open ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13.5px] text-ink-3">Зарегистрировано по ошибке (не обращение или дополнение к другому делу)?</p>
          <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Вернуть в разбор почты</Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-[14px] font-medium text-ink">Вернуть письмо в «Разбор почты»</p>
          <p className="text-[13.5px] text-ink-2">
            Дело № {number} будет снято с регистрации и останется только в истории, номер освободится. Поручение, если оно есть, отменится, доступ исполнителей закроется. Письмо РКА снова появится в «Разборе почты»: его можно зарегистрировать заново или приобщить к другому делу.
          </p>
          <Field label="Причина"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: это дополнение к делу № 9" /></Field>
          <Err error={error} />
          <div className="flex gap-2">
            <Button variant="danger" disabled={pending || reason.trim().length < 5} onClick={() => run(() => returnToInboxAction({ caseId, reason }), () => router.push("/inbox"))}>
              {pending ? "Возвращаем…" : "Вернуть в разбор"}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>Отмена</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────── Предварительная проверка проекта (FLOW-04) ───────── */

export function PreapprovePanel({ caseId, cycleId, version, drafts }: { caseId: string; cycleId: string; version: number; drafts: { id: string; name: string; at: string; sha: string }[] }) {
  const { pending, error, run } = useAction();
  const [draft, setDraft] = useState(drafts[drafts.length - 1]?.id ?? "");
  const [remarks, setRemarks] = useState("");
  const [mode, setMode] = useState<"approve" | "rework">("approve");
  return (
    <Section title="Предварительная проверка проекта">
      <p className="mb-3 text-[13.5px] text-ink-3">До вашего одобрения члены комиссии не получают доступ к проекту.</p>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-[13px] font-medium text-ink-2">Версия проекта</legend>
        {drafts.map((d) => (
          <label key={d.id} className="flex items-center gap-3 rounded-md border border-line px-3 py-2 text-[13.5px] has-[:checked]:border-petrol has-[:checked]:bg-petrol-50">
            <input type="radio" name="draft" value={d.id} checked={draft === d.id} onChange={() => setDraft(d.id)} />
            <a href={`/api/files/${d.id}`} className="text-petrol hover:underline">{d.name}</a>
            <span className="text-ink-3 tnum">{new Date(d.at).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", dateStyle: "short", timeStyle: "short" })}</span>
            <Hash value={d.sha} />
          </label>
        ))}
      </fieldset>
      <div className="mt-4 flex gap-4 text-[13.5px]">
        <label className="flex items-center gap-2"><input type="radio" checked={mode === "approve"} onChange={() => setMode("approve")} /> Одобрить для обсуждения</label>
        <label className="flex items-center gap-2"><input type="radio" checked={mode === "rework"} onChange={() => setMode("rework")} /> Вернуть исполнителю</label>
      </div>
      {mode === "rework" && (
        <div className="mt-3"><Field label="Замечания (в том числе устные)"><Textarea rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field></div>
      )}
      <Err error={error} />
      <div className="mt-4">
        <Button variant={mode === "approve" ? "seal" : "secondary"} disabled={pending || !draft} onClick={() => run(() => preapproveAction({ caseId, cycleId, draftVersionId: draft, decision: mode, remarks, expectedVersion: version }))}>
          {pending ? "Сохраняем…" : mode === "approve" ? "Предварительно одобрить" : "Зафиксировать замечания"}
        </Button>
      </div>
    </Section>
  );
}

/* ───────── Обсуждение и голосование (FLOW-05) ───────── */

export function OpenVotingForm({ caseId, cycleId, version, materials, round }: { caseId: string; cycleId: string; version: number; materials: { id: string; name: string }[]; round: number }) {
  const { pending, error, run } = useAction();
  const [testFirst, setTestFirst] = useState(true);
  const [hours, setHours] = useState("24");
  const [picked, setPicked] = useState<string[]>(materials.map((m) => m.id));
  return (
    <Section title={round > 1 ? `Открыть голосование — ${round}-й тур` : "Открыть обсуждение и голосование"}>
      <p className="mb-4 text-[13.5px] text-ink-3">Будут зафиксированы версия проекта, выбранные материалы и состав комиссии на сегодня. Каждый член получит персональную ссылку: проект, материалы и голосование открываются по ней без входа.</p>
      <fieldset className="space-y-2">
        <legend className="sr-only">Порядок рассылки</legend>
        <label className="flex items-start gap-3 rounded-md border border-line p-3 has-[:checked]:border-petrol has-[:checked]:bg-petrol-50">
          <input type="radio" className="mt-1" checked={testFirst} onChange={() => setTestFirst(true)} />
          <span><span className="block text-[14px] font-medium text-ink">Сначала проверочное письмо мне</span><span className="text-[13px] text-ink-3">Письмо уходит только председателю. После проверки — кнопка «Разослать всем»; срок отсчитывается от рассылки.</span></span>
        </label>
        <label className="flex items-start gap-3 rounded-md border border-line p-3 has-[:checked]:border-petrol has-[:checked]:bg-petrol-50">
          <input type="radio" className="mt-1" checked={!testFirst} onChange={() => setTestFirst(false)} />
          <span><span className="block text-[14px] font-medium text-ink">Сразу разослать всем</span><span className="text-[13px] text-ink-3">Письма уходят всем членам с отметкой «Получает рассылку голосования».</span></span>
        </label>
      </fieldset>
      {!testFirst && <div className="mt-3 max-w-[220px]"><Field label="Срок голосования, часов"><Input inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ""))} /></Field></div>}
      {materials.length > 0 && (
        <fieldset className="mt-4 space-y-1.5">
          <legend className="mb-1 text-[13px] font-medium text-ink-2">Материалы для ознакомления</legend>
          {materials.map((m) => (
            <label key={m.id} className="flex items-center gap-2 text-[13.5px]">
              <input type="checkbox" checked={picked.includes(m.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id))} />
              {m.name}
            </label>
          ))}
        </fieldset>
      )}
      <Err error={error} />
      <div className="mt-4">
        <Button disabled={pending} onClick={() => run(() => openVotingAction({ caseId, cycleId, testFirst, hours: Number(hours) || 24, materialVersionIds: picked, expectedVersion: version }))}>
          {pending ? "Открываем…" : testFirst ? "Открыть и отправить письмо мне" : "Открыть и разослать всем"}
        </Button>
      </div>
    </Section>
  );
}

export function BroadcastPanel({ caseId, cycleId, version, chairLink, chairSent }: { caseId: string; cycleId: string; version: number; chairLink: string | null; chairSent: boolean }) {
  const { pending, error, run } = useAction();
  const [hours, setHours] = useState("24");
  return (
    <Section title="Проверка письма председателем">
      <p className="text-[13.5px] text-ink-2">
        {chairSent ? "Проверочное письмо отправлено на ваш адрес — такое же получат все члены." : "Проверочное письмо отправляется на ваш адрес."} Откройте его и страницу голосования; если всё верно — разошлите всем.
        {chairLink && (
          <>
            {" "}
            <a className="text-petrol underline" href={chairLink} target="_blank" rel="noopener noreferrer">Открыть мою страницу голосования</a>
          </>
        )}
      </p>
      <div className="mt-3 max-w-[220px]"><Field label="Срок голосования, часов" hint="Отсчёт — с момента рассылки"><Input inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ""))} /></Field></div>
      <Err error={error} />
      <div className="mt-4">
        <Button variant="seal" disabled={pending} onClick={() => run(() => broadcastVotingAction({ caseId, cycleId, hours: Number(hours) || 24, expectedVersion: version }))}>
          {pending ? "Рассылаем…" : "Разослать всем"}
        </Button>
      </div>
    </Section>
  );
}

export function CorrectQuorumPanel({ caseId, cycleId, version }: { caseId: string; cycleId: string; version: number }) {
  const { pending, error, run } = useAction();
  const [basis, setBasis] = useState("п. 20 Положения о Комиссии (утв. 19.02.2022): порог кворума пересчитан для фактического состава голосования");
  return (
    <Section title="Кворум посчитан по порогу для другого состава">
      <p className="text-[13.5px] text-ink-2">
        Голоса учтены верно, но порог был задан для другого числа членов комиссии, поэтому протокол показал «Решение не определено». Платформа пересчитает кворум по тем же голосам и приложит к протоколу отдельное уточнение. Протокол и голоса не изменятся.
      </p>
      <div className="mt-3"><Field label="Основание"><Textarea rows={2} value={basis} onChange={(e) => setBasis(e.target.value)} /></Field></div>
      <Err error={error} />
      <div className="mt-4">
        <Button variant="seal" disabled={pending || basis.trim().length < 10} onClick={() => run(() => correctQuorumAction({ caseId, cycleId, basis, expectedVersion: version }))}>
          {pending ? "Оформляем…" : "Уточнить кворум"}
        </Button>
      </div>
    </Section>
  );
}

export function NewRoundPanel({ caseId, cycleId, version, nextNumber, canReuse }: { caseId: string; cycleId: string; version: number; nextNumber: number; canReuse: boolean }) {
  const { pending, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [basis, setBasis] = useState("");
  const [reuse, setReuse] = useState(false);
  if (!open)
    return (
      <div>
        <Button variant="secondary" onClick={() => setOpen(true)}>Открыть {nextNumber}-й тур голосования</Button>
      </div>
    );
  return (
    <Section title={`${nextNumber}-й тур голосования`}>
      <p className="text-[13.5px] text-ink-3">Новый цикл в том же деле: протокол и голоса прошлого тура сохраняются. Исполнитель присылает новый проект на почту комиссии — он будет приобщён к новому туру; затем предварительное одобрение и новые персональные ссылки.</p>
      <div className="mt-3"><Field label="Основание (например: не набрано большинство; замечания членов комиссии)"><Textarea rows={2} value={basis} onChange={(e) => setBasis(e.target.value)} /></Field></div>
      {canReuse && (
        <label className="mt-3 flex items-center gap-2 text-[13.5px]">
          <input type="checkbox" checked={reuse} onChange={(e) => setReuse(e.target.checked)} /> Поставить на голосование прежний текст проекта (без новой редакции)
        </label>
      )}
      <Err error={error} />
      <div className="mt-4 flex gap-2">
        <Button disabled={pending || basis.trim().length < 5} onClick={() => run(() => startNewRoundAction({ caseId, cycleId, basis, reuseDraft: reuse, expectedVersion: version }))}>
          {pending ? "Открываем…" : "Открыть новый тур"}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>Отмена</Button>
      </div>
    </Section>
  );
}

export function ClosePanel({ caseId, cycleId, version, closesAt }: { caseId: string; cycleId: string; version: number; closesAt: string | null }) {
  const { pending, error, run } = useAction();
  const early = !!closesAt && new Date(closesAt).getTime() > Date.now();
  const [basis, setBasis] = useState("");
  return (
    <Section title="Голосование идёт">
      <p className="text-[13.5px] text-ink-3">После закрытия платформа сформирует протокол в этом деле по зафиксированным правилам кворума и решения.</p>
      {early && <div className="mt-3"><Field label="Основание досрочного закрытия" hint={`Срок голосования — ${new Date(closesAt!).toLocaleString("ru-RU", { timeZone: "Asia/Almaty" })}`}><Input value={basis} onChange={(e) => setBasis(e.target.value)} /></Field></div>}
      <Err error={error} />
      <div className="mt-4">
        <Button disabled={pending || (early && basis.trim().length < 5)} onClick={() => run(() => closeVotingAction({ caseId, cycleId, earlyBasis: basis, expectedVersion: version }))}>
          {pending ? "Формируем протокол…" : early ? "Закрыть досрочно и сформировать протокол" : "Закрыть и сформировать протокол"}
        </Button>
      </div>
    </Section>
  );
}

/* ───────── Финализация (FLOW-08, FLOW-14) ───────── */

export function FinalRoutePanel({ caseId, cycleId, version }: { caseId: string; cycleId: string; version: number }) {
  const { pending, error, run } = useAction();
  const [route, setRoute] = useState<"as_is" | "rework">("as_is");
  const [remarks, setRemarks] = useState("");
  return (
    <Section title="Окончательная редакция">
      <fieldset className="space-y-2">
        <legend className="sr-only">Маршрут</legend>
        <label className="flex items-start gap-3 rounded-md border border-line p-3 has-[:checked]:border-petrol has-[:checked]:bg-petrol-50">
          <input type="radio" className="mt-1" checked={route === "as_is"} onChange={() => setRoute("as_is")} />
          <span><span className="block text-[14px] font-medium text-ink">Принять проголосованный проект без изменений</span><span className="text-[13px] text-ink-3">Используется та же версия; повторно присылать файл не нужно.</span></span>
        </label>
        <label className="flex items-start gap-3 rounded-md border border-line p-3 has-[:checked]:border-petrol has-[:checked]:bg-petrol-50">
          <input type="radio" className="mt-1" checked={route === "rework"} onChange={() => setRoute("rework")} />
          <span><span className="block text-[14px] font-medium text-ink">Запросить доработку</span><span className="text-[13px] text-ink-3">Исполнитель пришлёт окончательную редакцию на почту комиссии.</span></span>
        </label>
      </fieldset>
      {route === "rework" && <div className="mt-3"><Field label="Замечания, включая устные и телефонные"><Textarea rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field></div>}
      <Err error={error} />
      <div className="mt-4"><Button disabled={pending} onClick={() => run(() => chooseFinalRouteAction({ caseId, cycleId, route, remarks, expectedVersion: version }))}>{pending ? "Сохраняем…" : "Подтвердить маршрут"}</Button></div>
    </Section>
  );
}

export function ApproveFinalPanel({ caseId, cycleId, version, route, finalVersion, votedVersionId }: { caseId: string; cycleId: string; version: number; route: "as_is" | "rework"; finalVersion: { id: string; name: string; sha: string } | null; votedVersionId: string | null }) {
  const { pending, error, run } = useAction();
  const [note, setNote] = useState("");
  return (
    <Section title="Утвердить окончательную редакцию">
      {finalVersion ? (
        <p className="text-[13.5px] text-ink-2">
          Окончательная редакция: <a className="text-petrol hover:underline" href={`/api/files/${finalVersion.id}`}>{finalVersion.name}</a> <Hash value={finalVersion.sha} />
        </p>
      ) : (
        <p className="text-[13.5px] text-bad">Окончательная редакция не найдена</p>
      )}
      {route === "rework" && votedVersionId && (
        <>
          <p className="mt-2 text-[13.5px] text-ink-3">
            Сравните с <a className="text-petrol hover:underline" href={`/api/files/${votedVersionId}`}>проголосованной версией</a>. Одобрение старой версии не переносится на новую без вашей проверки.
          </p>
          <div className="mt-3"><Field label="Как учтены замечания"><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
        </>
      )}
      <Err error={error} />
      <div className="mt-4">
        <Button variant="seal" disabled={pending || !finalVersion} onClick={() => run(() => approveFinalAction({ caseId, cycleId, versionId: finalVersion!.id, conformityNote: note, expectedVersion: version }))}>
          {pending ? "Утверждаем…" : "Утвердить окончательную редакцию"}
        </Button>
      </div>
    </Section>
  );
}

export function PreparePdfPanel({ caseId, cycleId, version }: { caseId: string; cycleId: string; version: number }) {
  const { pending, error, run } = useAction();
  return (
    <Section title="Подготовить PDF для подписи">
      <p className="text-[13.5px] text-ink-3">Платформа зафиксирует сведения для карточки проверки, поставит постоянный QR в конце заключения и сформирует PDF. После подписи байты PDF не меняются.</p>
      <Err error={error} />
      <div className="mt-4"><Button disabled={pending} onClick={() => run(() => preparePdfAction({ caseId, cycleId, expectedVersion: version }))}>{pending ? "Формируем PDF…" : "Сформировать PDF с QR"}</Button></div>
    </Section>
  );
}

/* ───────── Личная ЭЦП (SIGN-01..04) ───────── */

type AuthStatus = { state: string; qrCodeDataUrl: string | null; mobileLink: string | null; businessLink: string | null; expireAt: string | null; error: string | null };
type SignStatus = { state: string; label?: string; qrCodeDataUrl?: string | null; mobileLink?: string | null; businessLink?: string | null; expireAt?: string | null; error?: string | null; auth?: AuthStatus | null };

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("ru-RU", { timeZone: "Asia/Almaty", hour: "2-digit", minute: "2-digit" });

export function SignPanel({ caseId, versionId, lastSession }: { caseId: string; versionId: string; lastSession: { id: string; state: string } | null }) {
  const router = useRouter();
  const { pending, error, run, setError } = useAction();
  const key = useKey();
  const [session, setSession] = useState<string | null>(lastSession && ["created", "data_submitted", "waiting", "signature_saved", "registered", "auth_required", "needs_reconcile"].includes(lastSession.state) ? lastSession.id : null);
  const [status, setStatus] = useState<SignStatus | null>(null);

  useEffect(() => {
    if (!session) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = (await signingStatusAction({ sessionId: session })) as { ok: boolean; data?: SignStatus; error?: string };
        if (stop) return;
        if (r.ok && r.data) {
          setStatus(r.data);
          if (["verified", "expired", "refused", "error"].includes(r.data.state)) {
            router.refresh();
            return;
          }
        }
      } catch {
        /* сеть — продолжаем опрос; подпись получает фоновый процесс независимо от вкладки */
      }
      if (!stop) setTimeout(tick, 3000);
    };
    tick();
    return () => {
      stop = true;
    };
  }, [session, router]);

  const start = () =>
    run(async () => {
      const r = await startSigningAction({ documentVersionId: versionId, idempotencyKey: key, caseId });
      if (r.ok) {
        const data = r.data as unknown as { sessionId: string } & SignStatus;
        setSession(data.sessionId);
        setStatus({ ...data, state: "waiting" });
      }
      return r;
    });

  return (
    <Section title="Личная ЭЦП председателя">
      <p className="text-[13.5px] text-ink-3">
        Подпись ставится в eGov Mobile или eGov Business. Закрытый ключ и пароль платформа не получает. Результат принимает фоновый процесс: вкладку можно закрыть, повторно подписывать не придётся.
      </p>
      {!session && (
        <>
          <Err error={error} />
          <div className="mt-4">
            <Button variant="seal" disabled={pending} onClick={start}>{pending ? "Создаём сеанс…" : "Подписать ЭЦП"}</Button>
          </div>
        </>
      )}
      {session && status && (
        <div className="mt-4 grid gap-5 sm:grid-cols-[200px_1fr]">
          {status.qrCodeDataUrl && ["waiting", "data_submitted", "created"].includes(status.state) ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={status.qrCodeDataUrl} alt="QR-код сеанса подписания eGov. Отсканируйте в приложении eGov Mobile." className="size-[200px] rounded-md border border-line bg-white p-2" />
          ) : (
            <div className="flex size-[200px] items-center justify-center rounded-md border border-line bg-sunken text-center text-[13px] text-ink-3">{status.label ?? status.state}</div>
          )}
          <div className="space-y-3 text-[13.5px]">
            <p>
              <Badge tone={status.state === "verified" ? "seal" : ["error", "expired", "refused", "auth_required", "needs_reconcile"].includes(status.state) ? "bad" : "petrol"}>{status.label ?? status.state}</Badge>
            </p>
            {["waiting", "data_submitted", "created"].includes(status.state) && (
              <>
                <p className="text-ink-2">Отсканируйте этот временный QR в eGov Mobile. Это не постоянный QR проверки, он действует только для сеанса{status.expireAt ? ` до ${new Date(status.expireAt).toLocaleTimeString("ru-RU", { timeZone: "Asia/Almaty", hour: "2-digit", minute: "2-digit" })}` : ""}.</p>
                <div className="flex flex-wrap gap-2">
                  {status.mobileLink && <a className="rounded-md border border-line-strong px-3 py-1.5 text-petrol hover:bg-sunken" href={status.mobileLink}>Открыть в eGov Mobile</a>}
                  {status.businessLink && <a className="rounded-md border border-line-strong px-3 py-1.5 text-petrol hover:bg-sunken" href={status.businessLink}>Открыть в eGov Business</a>}
                </div>
              </>
            )}
            {status.state === "auth_required" && (
              <SigexAuthStep
                auth={status.auth ?? null}
                pending={pending}
                onStart={() =>
                  run(async () => {
                    const r = await startSigexAuthAction({ sessionId: session, caseId });
                    if (r.ok) setStatus((prev) => (prev ? { ...prev, auth: r.data } : prev));
                    return r;
                  })
                }
              />
            )}
            {status.state === "needs_reconcile" && (
              <>
                <p className="text-ink-2">Подпись уже получена и сохранена. Нужно завершить регистрацию и проверку у поставщика подписи, повторно подписывать не нужно.</p>
                <Button variant="secondary" disabled={pending} onClick={() => run(() => resumeSigningAction({ sessionId: session, caseId }))}>Продолжить проверку</Button>
              </>
            )}
            {["expired", "refused", "error"].includes(status.state) && (
              <Button variant="seal" disabled={pending} onClick={() => { setSession(null); setStatus(null); setError(null); }}>Начать новый сеанс</Button>
            )}
            {status.error && <p className="text-bad">{status.error}</p>}
            <Err error={error} />
          </div>
        </div>
      )}
    </Section>
  );
}

/** Вход в SIGEX от имени председателя: временный QR eGov только для входа (SIGN-06). */
function SigexAuthStep({ auth, pending, onStart }: { auth: AuthStatus | null; pending: boolean; onStart: () => void }) {
  const active = !!auth && (auth.state === "created" || auth.state === "waiting");
  const processing = !!auth && (auth.state === "signed" || auth.state === "used");
  return (
    <div className="space-y-3">
      <p className="text-ink-2">Подпись уже сохранена. Отсканируйте QR, чтобы платформа зарегистрировала её в SIGEX от вашего имени. Повторно подписывать заключение не нужно.</p>
      {active && auth?.qrCodeDataUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={auth.qrCodeDataUrl} alt="QR-код входа в SIGEX. Отсканируйте в приложении eGov Mobile." className="size-[180px] rounded-md border border-line bg-white p-2" />
      )}
      {active && (
        <>
          <p className="text-[13px] text-ink-3">Временный QR только для входа{auth?.expireAt ? `, действует до ${hhmm(auth.expireAt)}` : ""}.</p>
          <div className="flex flex-wrap gap-2">
            {auth?.mobileLink && <a className="rounded-md border border-line-strong px-3 py-1.5 text-petrol hover:bg-sunken" href={auth.mobileLink}>Открыть в eGov Mobile</a>}
            {auth?.businessLink && <a className="rounded-md border border-line-strong px-3 py-1.5 text-petrol hover:bg-sunken" href={auth.businessLink}>Открыть в eGov Business</a>}
          </div>
        </>
      )}
      {processing && <p className="text-[13px] text-ink-2">Вход подтверждён. Платформа регистрирует и проверяет подпись.</p>}
      {auth && ["expired", "refused", "error"].includes(auth.state) && (
        <p className="text-[13px] text-bad">{auth.state === "expired" ? "Срок QR для входа истёк." : auth.state === "refused" ? "Вход отменён в eGov." : auth.error ?? "Вход не выполнен."} Запросите новый QR.</p>
      )}
      {!active && !processing && (
        <Button variant="seal" disabled={pending} onClick={onStart}>{pending ? "Готовим QR…" : "Подтвердить вход в SIGEX"}</Button>
      )}
    </div>
  );
}

/* ───────── Комплект в РКА (DOC-07, DOC-10, OUT-11) ───────── */

export function PreparePackageForm({ caseId, cycleId, lang, langMismatch, suggestions }: { caseId: string; cycleId: string; lang: "ru" | "kk" | null; langMismatch: boolean; suggestions: { id: string; name: string }[] }) {
  const { pending, error, run } = useAction();
  const key = useKey();
  const [l, setL] = useState<"ru" | "kk" | "">(lang ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [extra, setExtra] = useState("");
  return (
    <Section title="Подготовить комплект в РКА">
      <p className="mb-4 text-[13.5px] text-ink-3">Платформа зарезервирует исходящий номер и сформирует сопроводительное письмо по образцу Комиссии (PDF и Word): итоги голосования, «Приложение: заключение № … — на N л.». В РКА уходят PDF письма и PDF заключения с QR. Сначала можно отправить комплект себе на проверку; в РКА — только после вашего согласия.</p>
      {langMismatch && <div className="mb-4"><Notice tone="warn" title="Язык заключения отличается от языка обращения">Сопроводительное письмо по правилу готовится на языке обращения. Выберите язык явно.</Notice></div>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Язык сопроводительного письма">
          <Select value={l} onChange={(e) => setL(e.target.value as "ru" | "kk")}>
            <option value="">Выберите язык</option>
            <option value="ru">Русский</option>
            <option value="kk">Қазақша</option>
          </Select>
        </Field>
      </div>
      <div className="mt-4">
        <Field label="Дополнительный абзац письма" hint="Необязательно. Встанет после абзаца с итогами голосования (например, ответ на запрос РКА)">
          <Textarea rows={3} value={extra} onChange={(e) => setExtra(e.target.value)} />
        </Field>
      </div>
      <fieldset className="mt-4 space-y-1.5">
        <legend className="mb-1 text-[13px] font-medium text-ink-2">Дополнительно приложить Word исполнителя (обычно не нужно)</legend>
        {suggestions.length === 0 && <p className="text-[13px] text-ink-3">Связанных проектов в формате Word нет.</p>}
        {suggestions.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-[13.5px]">
            <input type="checkbox" checked={picked.includes(s.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} />
            {s.name}
          </label>
        ))}
      </fieldset>
      <Err error={error} />
      <div className="mt-4"><Button disabled={pending || !l} onClick={() => run(() => prepareRkaPackageAction({ caseId, cycleId, includeDraftVersionIds: picked, lang: l || null, extraParagraph: extra, idempotencyKey: key }))}>{pending ? "Готовим комплект…" : "Подготовить комплект"}</Button></div>
    </Section>
  );
}

export function PackagePanel({ caseId, outgoing: o, draftOptions, included, langMismatch }: { caseId: string; outgoing: { id: string; version: number; hash: string; subject: string; body: string; to: string[]; from: string; lang: string; number: string }; draftOptions: { id: string; name: string }[]; included: string[]; langMismatch: boolean }) {
  const { pending, error, run } = useAction();
  const key = useKey();
  const [picked, setPicked] = useState<string[]>(included);
  const [previewSent, setPreviewSent] = useState(false);
  const [reject, setReject] = useState<string | null>(null);
  const changed = picked.length !== included.length || picked.some((x) => !included.includes(x));
  return (
    <div className="rounded-lg border border-seal/40 bg-seal-50/40 p-4">
      <p className="text-[14px] font-semibold text-ink">Проверьте комплект перед направлением в РКА</p>
      {langMismatch && <p className="mt-1 text-[13px] text-warn">Язык заключения отличается от языка обращения; письмо подготовлено на языке обращения.</p>}
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-2">
        <div><dt className="text-ink-3">От</dt><dd>{o.from}</dd></div>
        <div><dt className="text-ink-3">Кому</dt><dd>{o.to.join(", ")}</dd></div>
        <div><dt className="text-ink-3">Исходящий номер</dt><dd className="doc-number">{o.number}</dd></div>
        <div><dt className="text-ink-3">Версия комплекта</dt><dd><Hash value={o.hash} /></dd></div>
      </dl>
      <div className="mt-4 rounded-md border border-line bg-surface p-4">
        <p className="text-[13.5px] font-medium text-ink">{o.subject}</p>
        <pre className="mt-2 whitespace-pre-wrap font-sans text-[14px] leading-relaxed text-ink-2">{o.body}</pre>
      </div>
      {draftOptions.length > 0 && (
        <fieldset className="mt-4 space-y-1.5">
          <legend className="mb-1 text-[13px] font-medium text-ink-2">Приложения исполнителя</legend>
          {draftOptions.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-[13.5px]">
              <input type="checkbox" checked={picked.includes(s.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} />
              {s.name}
            </label>
          ))}
          {changed && <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => updatePackageFilesAction({ caseId, outgoingId: o.id, includeDraftVersionIds: picked, expectedVersion: o.version }))}>Обновить опись</Button>}
        </fieldset>
      )}
      <Err error={error} />
      {reject !== null ? (
        <div className="mt-4 space-y-2">
          <Field label="Причина"><Textarea rows={2} value={reject} onChange={(e) => setReject(e.target.value)} /></Field>
          <div className="flex gap-2">
            <Button variant="danger" disabled={pending || reject.trim().length < 3} onClick={() => run(() => rejectPackageAction({ caseId, outgoingId: o.id, reason: reject }), () => setReject(null))}>Отклонить комплект</Button>
            <Button variant="ghost" onClick={() => setReject(null)}>Не отклонять</Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="seal" disabled={pending || changed} onClick={() => run(() => approvePackageAction({ caseId, outgoingId: o.id, shownHash: o.hash, idempotencyKey: key }))}>
            {pending ? "Согласуем и направляем…" : "Согласовать комплект и направить в РКА"}
          </Button>
          <Button variant="secondary" disabled={pending} onClick={() => run(() => sendPackagePreviewAction({ caseId, outgoingId: o.id }), () => setPreviewSent(true))}>
            Отправить мне на проверку
          </Button>
          <Button variant="ghost" onClick={() => setReject("")}>Отклонить</Button>
        </div>
      )}
      {previewSent && <p className="mt-2 text-[13px] text-ok">Проверочное письмо с теми же вложениями отправлено на ваш адрес. В РКА ничего не ушло.</p>}
      <p className="mt-3 text-[12.5px] text-ink-3">Согласие относится к этой версии комплекта. Изменение адресата, текста или файлов потребует повторного согласия. CMS и служебные журналы в письмо не входят.</p>
    </div>
  );
}

/* ───────── Неизвестный результат отправки (OUT-06) ───────── */

export function UnknownSendPanel({ caseId, outgoingId, needsDecision }: { caseId: string; outgoingId: string; needsDecision: boolean }) {
  const { pending, error, run } = useAction();
  const [basis, setBasis] = useState("");
  if (!needsDecision) return <p className="mt-3 text-[13px] text-ink-3">Идёт автоматическая сверка с папкой «Отправленные». Повторная отправка не выполняется.</p>;
  return (
    <div className="mt-4 rounded-md border border-bad/30 bg-bad-50/50 p-4">
      <p className="text-[14px] font-medium text-ink">Две сверки не нашли письмо в «Отправленных»</p>
      <p className="mt-1 text-[13.5px] text-ink-2">Откройте ящик комиссии и проверьте папку «Отправленные». Отсутствие письма в поиске ещё не доказывает, что оно не ушло.</p>
      <div className="mt-3"><Field label="Что показала проверка"><Input value={basis} onChange={(e) => setBasis(e.target.value)} placeholder="Например: письма от 21.10 в «Отправленных» нет" /></Field></div>
      <Err error={error} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={pending || basis.trim().length < 5} onClick={() => run(() => resolveUnknownSendAction({ caseId, outgoingId, decision: "confirm_sent", basis }))}>Письмо найдено — отметить отправленным</Button>
        <Button disabled={pending || basis.trim().length < 5} onClick={() => run(() => resolveUnknownSendAction({ caseId, outgoingId, decision: "resend", basis }))}>Письма нет — отправить повторно</Button>
      </div>
    </div>
  );
}
