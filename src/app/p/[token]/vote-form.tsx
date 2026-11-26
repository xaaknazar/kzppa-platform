"use client";
import { useState } from "react";
import clsx from "clsx";
import { castVoteByTokenAction } from "./actions";

type Choice = "for" | "against" | "abstain";

const L = {
  ru: {
    choices: [
      { v: "for", label: "За", hint: "Согласен с заключением" },
      { v: "against", label: "Против", hint: "Не согласен с заключением" },
      { v: "abstain", label: "Воздержался", hint: "Учитывается как участие" },
    ],
    legend: "Ваше решение:",
    next: "Продолжить",
    confirm: (c: string) => `Подтвердите голос: «${c}». Изменить его после отправки нельзя.`,
    back: "Назад",
    ok: "Подтвердить",
    sending: "Отправляем…",
    closed: "Голосование закрыто или ещё не открыто.",
    already: (c: string) => `Ваш голос «${c}» уже зарегистрирован. Повторное голосование не требуется.`,
    done: (c: string) => `Голос «${c}» зарегистрирован. Спасибо.`,
    comment: "Комментарий (по желанию)",
    net: "Нет связи. Проверьте интернет и нажмите ещё раз.",
  },
  kk: {
    choices: [
      { v: "for", label: "Жақтаймын", hint: "Қорытындымен келісемін" },
      { v: "against", label: "Қарсымын", hint: "Қорытындымен келіспеймін" },
      { v: "abstain", label: "Қалыс қаламын", hint: "Қатысу ретінде есептеледі" },
    ],
    legend: "Сіздің шешіміңіз:",
    next: "Жалғастыру",
    confirm: (c: string) => `Дауысыңызды растаңыз: «${c}». Жіберілгеннен кейін өзгерту мүмкін емес.`,
    back: "Артқа",
    ok: "Растау",
    sending: "Жіберілуде…",
    closed: "Дауыс беру жабық немесе әлі ашылмаған.",
    already: (c: string) => `Сіздің «${c}» дауысыңыз тіркелген. Қайта дауыс беру қажет емес.`,
    done: (c: string) => `«${c}» дауысы тіркелді. Рақмет.`,
    comment: "Түсініктеме (қалауыңыз бойынша)",
    net: "Байланыс жоқ. Интернетті тексеріп, қайта басыңыз.",
  },
} as const;

export function TokenVoteForm({ token, lang, open, voted }: { token: string; lang: "ru" | "kk"; open: boolean; voted: Choice | null }) {
  const t = L[lang];
  const label = (c: Choice) => t.choices.find((x) => x.v === c)!.label;
  const [choice, setChoice] = useState<Choice | null>(null);
  const [comment, setComment] = useState("");
  const [step, setStep] = useState<"pick" | "confirm" | "sending" | "done">(voted ? "done" : "pick");
  const [message, setMessage] = useState<string | null>(voted ? t.already(label(voted)) : null);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(() => crypto.randomUUID());

  if (step === "done") return <p role="status" className="rounded-md border border-ok/30 bg-ok-50 px-4 py-3 text-[15px] font-medium text-ok">{message}</p>;
  if (!open) return <p className="rounded-md bg-sunken px-4 py-3 text-[14.5px] text-ink-2">{t.closed}</p>;

  async function send() {
    if (!choice) return;
    setStep("sending");
    setError(null);
    try {
      const r = await castVoteByTokenAction({ token, choice, comment: comment.trim() || undefined, idempotencyKey: `p:${key}` });
      if (r.ok) {
        setMessage(t.done(label(choice)));
        setStep("done");
      } else {
        setError(r.error);
        setStep("confirm");
      }
    } catch {
      setError(t.net);
      setStep("confirm");
    }
  }

  return (
    <div>
      <fieldset disabled={step !== "pick"} className="space-y-2.5">
        <legend className="mb-3 text-[15px] font-medium text-ink">{t.legend}</legend>
        {t.choices.map((c) => (
          <button
            key={c.v}
            type="button"
            onClick={() => setChoice(c.v)}
            className={clsx(
              "flex w-full items-center justify-between gap-3 rounded-lg border px-4 py-4 text-left transition-colors",
              choice === c.v ? "border-petrol bg-petrol-50 ring-2 ring-petrol/20" : "border-line-strong bg-surface hover:border-petrol",
            )}
          >
            <span className="text-[17px] font-medium text-ink">{c.label}</span>
            <span className="text-right text-[13px] text-ink-3">{c.hint}</span>
          </button>
        ))}
        <label className="block pt-1 text-[13px] text-ink-3">
          {t.comment}
          <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-[14.5px] text-ink" />
        </label>
      </fieldset>
      {error && <p role="alert" className="mt-3 rounded-md bg-bad-50 px-3 py-2 text-[14px] text-bad">{error}</p>}
      {step === "pick" ? (
        <button type="button" disabled={!choice} onClick={() => setStep("confirm")} className="mt-5 h-12 w-full rounded-lg bg-petrol text-[16px] font-medium text-white disabled:opacity-40">
          {t.next}
        </button>
      ) : (
        <div className="mt-5 rounded-lg border border-line bg-sunken p-4">
          <p className="text-[15px] text-ink">{t.confirm(label(choice!))}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" disabled={step === "sending"} onClick={() => { setStep("pick"); setError(null); }} className="h-11 rounded-lg border border-line-strong bg-surface text-[15px] text-ink">
              {t.back}
            </button>
            <button type="button" disabled={step === "sending"} onClick={send} className="h-11 rounded-lg bg-petrol text-[15px] font-medium text-white disabled:opacity-60">
              {step === "sending" ? t.sending : t.ok}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
