"use client";

import { useState } from "react";
import { Input } from "@/components/ui";

export type PickerMember = { id: string; name: string; ready: boolean };
type Member = PickerMember;

/**
 * «Кому поручить»: отметить одного или нескольких членов комиссии. При нескольких —
 * выбрать ответственного (он первым в письме и подписывает проект первым).
 */
export function ExecutorPicker(p: { members: Member[]; selected: string[]; lead: string; onChange: (selected: string[], lead: string) => void; disabled?: boolean; suggestedId?: string | null }) {
  const [q, setQ] = useState("");
  const shown = p.members.filter((m) => !q.trim() || m.name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...p.selected, id] : p.selected.filter((x) => x !== id);
    const lead = next.includes(p.lead) ? p.lead : next[0] ?? "";
    p.onChange(next, lead);
  };
  const suggested = p.suggestedId ? p.members.find((m) => m.id === p.suggestedId) : undefined;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <Input className="max-w-xs" placeholder="Поиск по фамилии" value={q} onChange={(e) => setQ(e.target.value)} disabled={p.disabled} />
        {suggested && !p.selected.includes(suggested.id) && (
          <button type="button" className="text-[13px] text-petrol underline" disabled={p.disabled} onClick={() => toggle(suggested.id, true)}>
            Следующий по очереди: {suggested.name} — добавить
          </button>
        )}
      </div>
      <div className="mt-3 grid max-h-80 gap-x-4 gap-y-1 overflow-y-auto rounded-md border border-line p-3 sm:grid-cols-2">
        {[...shown.filter((m) => p.selected.includes(m.id)), ...shown.filter((m) => !p.selected.includes(m.id))].map((m) => {
          const on = p.selected.includes(m.id);
          return (
            <div key={m.id} className={`rounded px-1.5 py-1 ${on ? "bg-petrol-50" : ""}`}>
              <label className="flex items-start gap-2 text-[13.5px] text-ink">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--color-petrol)]" checked={on} disabled={p.disabled || (!on && p.selected.length >= 10)} onChange={(e) => toggle(m.id, e.target.checked)} />
                <span>
                  {m.name}
                  {!m.ready && <span className="ml-1 text-[11.5px] text-warn">нет обращения по имени</span>}
                </span>
              </label>
              {on && p.selected.length > 1 && (
                <label className="ml-6 mt-0.5 flex items-center gap-1.5 text-[12px] text-ink-3">
                  <input type="radio" name="lead" checked={p.lead === m.id} onChange={() => p.onChange(p.selected, m.id)} disabled={p.disabled} />
                  {p.lead === m.id ? <span className="font-medium text-petrol">ответственный</span> : "сделать ответственным"}
                </label>
              )}
            </div>
          );
        })}
        {!shown.length && <p className="text-[13px] text-ink-3">Никого не нашли</p>}
      </div>
      <p className="mt-2 text-[12.5px] text-ink-3">
        {p.selected.length === 0
          ? "Отметьте одного члена комиссии или нескольких — для коллективного поручения."
          : p.selected.length === 1
            ? `Исполнитель: ${p.members.find((m) => m.id === p.selected[0])?.name}.`
            : `Коллективное поручение: ${p.selected.length} исполнителей, ответственный — ${p.members.find((m) => m.id === p.lead)?.name}. Одно письмо уйдёт всем, проект может прислать любой.`}
      </p>
    </div>
  );
}

