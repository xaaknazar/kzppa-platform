"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LANG_LABEL } from "@/domain/language";
import type { Lang } from "@/domain/types";
import { Button, Field, Input, Notice, Select, Textarea, fmtSize } from "@/components/ui";
import { registerManualCaseAction } from "./actions";
import { MANUAL_CASE_MAX_BYTES } from "@/domain/manual-case";

const MAX = MANUAL_CASE_MAX_BYTES;

export function ManualCaseForm() {
  const router = useRouter();
  const key = useRef<string>("");
  const [files, setFiles] = useState<File[]>([]);
  const [lang, setLang] = useState<Lang | "">("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const total = files.reduce((a, f) => a + f.size, 0);

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    if (!String(fd.get("applicant") ?? "").trim()) return setError("Укажите заявителя: фамилию, имя и отчество адвоката.");
    if (!lang) return setError("Выберите язык обращения: от него зависит язык поручения.");
    if (total > MAX) return setError("Файлы вместе больше 4 МБ. Приложите основное письмо РКА, остальное можно добавить позже.");
    if (!key.current) key.current = crypto.randomUUID();
    fd.set("idempotencyKey", key.current);
    fd.set("lang", lang);
    start(async () => {
      try {
        const r = await registerManualCaseAction(fd);
        if (!r.ok) return setError(r.error);
        router.push(`/cases/${r.caseId}`);
      } catch {
        setError("Не удалось связаться с сервером. Нажмите кнопку ещё раз, повтор не создаст дубля.");
      }
    });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Заявитель" hint="Фамилия, имя, отчество адвоката, в защиту прав которого поступило обращение.">
        <Input name="applicant" required autoComplete="off" className="font-serif" disabled={pending} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Номер письма РКА" hint="Например, 04-01/1351">
          <Input name="rkaNumber" className="doc-number" autoComplete="off" disabled={pending} />
        </Field>
        <Field label="Дата письма РКА">
          <Input name="rkaDate" type="date" className="tnum" disabled={pending} />
        </Field>
        <Field label="Дата поступления" hint="Если пусто, сегодня.">
          <Input name="receivedAt" type="date" className="tnum" disabled={pending} />
        </Field>
      </div>
      <Field label="Регион / коллегия">
        <Input name="collegium" autoComplete="off" placeholder="Можно оставить пустым" disabled={pending} />
      </Field>
      <Field label="Краткое содержание">
        <Textarea name="summary" rows={4} disabled={pending} />
      </Field>
      <Field label="Язык обращения" hint="Определяет язык поручения и письма в РКА.">
        <Select value={lang} onChange={(e) => setLang(e.target.value as Lang | "")} required disabled={pending}>
          <option value="">Выберите язык</option>
          {(Object.keys(LANG_LABEL) as Lang[]).map((l) => (
            <option key={l} value={l}>
              {LANG_LABEL[l]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Файлы обращения" hint="Письмо РКА и приложения: PDF, Word, RTF, фото. Вместе до 4 МБ. Исполнитель получит их вместе с поручением.">
        <input
          name="files"
          type="file"
          multiple
          accept=".pdf,.doc,.docx,.rtf,.odt,.jpg,.jpeg,.png,.heic,.txt"
          disabled={pending}
          onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
          className="block w-full text-[14px] text-ink-2 file:mr-3 file:rounded file:border file:border-line-strong file:bg-surface file:px-3 file:py-1.5 file:text-[13px]"
        />
      </Field>
      {files.length > 0 && (
        <ul className="space-y-0.5 text-[13px] text-ink-2">
          {files.map((f) => (
            <li key={f.name}>
              {f.name} <span className="text-ink-3">· {fmtSize(f.size)}</span>
            </li>
          ))}
          <li className={total > MAX ? "text-bad" : "text-ink-3"}>Всего: {fmtSize(total)}</li>
        </ul>
      )}
      {files.length === 0 && (
        <Notice title="Без файлов исполнителю нечего будет изучать">Обращение можно завести и без файлов, но перед поручением приложите письмо РКА: перешлите его на почту комиссии и присоедините к делу в «Разборе почты».</Notice>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-bad">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <Button type="submit" disabled={pending}>
          {pending ? "Сохраняем…" : "Завести обращение"}
        </Button>
        <span className="text-[12.5px] text-ink-3">Получит следующий номер дела. Затем откроется карточка, где можно сразу дать поручение.</span>
      </div>
    </form>
  );
}
