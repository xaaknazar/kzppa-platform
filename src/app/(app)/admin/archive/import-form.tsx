"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { Badge, Button, Notice, Section } from "@/components/ui";
import { archiveImportAction } from "../actions";

type Result = Awaited<ReturnType<typeof archiveImportAction>>;
type Ok = Extract<Result, { ok: true }>["data"];

export function ArchiveImportForm() {
  const [json, setJson] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [check, setCheck] = useState<Ok | null>(null);
  const [done, setDone] = useState<Ok | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (apply: boolean) =>
    start(async () => {
      if (!json) return;
      setError(null);
      const r = await archiveImportAction(json, apply);
      if (!r.ok) return setError(r.error);
      if (apply) setDone(r.data);
      else setCheck(r.data);
    });

  const rep = (done ?? check)?.report;
  const toLoad = check?.report.cases.filter((c) => c.status === "new").length ?? 0;

  return (
    <div className="space-y-6">
      <Section title="Файл переноса">
        <input
          type="file"
          accept=".json,application/json"
          aria-label="Файл archive.json"
          className="text-[13.5px]"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            setCheck(null);
            setDone(null);
            setError(null);
            if (!f) return setJson(null);
            setName(f.name);
            setJson(await f.text());
          }}
        />
        <div className="mt-4 flex gap-2">
          <Button disabled={!json || pending} onClick={() => run(false)}>
            {pending && !check ? "Проверяю…" : "Проверить файл"}
          </Button>
        </div>
        {error && <p className="mt-3 text-[13px] text-bad">{error}</p>}
      </Section>

      {rep && (
        <Section title={done ? "Перенос выполнен" : `Проверка: ${name}`} aside={<span className="text-[13px] text-ink-3">{done ? "записано" : "ничего не записано"}</span>}>
          <div className="overflow-x-auto">
            <table className="w-full text-[13.5px]">
              <thead className="text-left text-[12.5px] text-ink-3">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">№</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Заявитель</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Туры (за / против / возд. / не голосовали)</th>
                  <th scope="col" className="py-2 pr-3 font-medium">События</th>
                  <th scope="col" className="py-2 font-medium">Состояние</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rep.cases.map((c) => (
                  <tr key={c.number}>
                    <td className="py-2 pr-3 tnum">{c.number}</td>
                    <td className="py-2 pr-3">{c.applicant}</td>
                    <td className="py-2 pr-3 tnum">
                      {c.rounds.map((r) => (
                        <span key={r.no} className="block">
                          Тур {r.no}: {r.tally.for} / {r.tally.against} / {r.tally.abstain} / {r.tally.none}
                        </span>
                      ))}
                    </td>
                    <td className="py-2 pr-3 tnum">{c.events}</td>
                    <td className="py-2">{c.status === "exists" ? <Badge>Уже в архиве</Badge> : <Badge tone="ok">{done ? "Перенесено" : "Будет перенесено"}</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rep.problems.length > 0 && (
            <div className="mt-4">
              <Notice tone="warn" title="Требует внимания">
                <ul className="list-disc pl-5">
                  {rep.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </Notice>
            </div>
          )}
          {done && (
            <p className="mt-4 text-[13.5px] text-ink-2">
              В архиве было {done.before.cases} обращений, стало {done.after.cases}. <Link href="/archive" className="text-petrol underline">Открыть архив</Link>
            </p>
          )}
          {!done && check && (
            <div className="mt-4">
              <Button disabled={pending || toLoad === 0} onClick={() => run(true)}>
                {pending ? "Переношу…" : `Перенести в архив (${toLoad})`}
              </Button>
            </div>
          )}
        </Section>
      )}
    </div>
  );
}
