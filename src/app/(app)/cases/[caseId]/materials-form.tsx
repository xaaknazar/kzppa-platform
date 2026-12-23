"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Section, Select, fmtSize } from "@/components/ui";
import { materialError, MATERIAL_ACCEPT, MATERIAL_MAX_BYTES, MATERIAL_PART_BYTES } from "@/domain/materials";
import { finishMaterialAction, startMaterialAction } from "@/app/actions";

async function sendPart(uploadId: string, n: number, body: Blob) {
  let last = "Нет связи с сервером";
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`/api/materials/${uploadId}?part=${n}`, { method: "PUT", body });
      if (r.ok) return;
      last = ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `Ошибка ${r.status}`;
      if (r.status < 500) break;
    } catch {}
    await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
  }
  throw new Error(last);
}

/** Приложить к делу файлы, которых нет в письмах на почту комиссии. */
export function AddMaterials({ caseId, voting }: { caseId: string; voting: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [category, setCategory] = useState<"supplement" | "incoming_original" | "draft">("supplement");
  const [source, setSource] = useState("");
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(0);

  const submit = async () => {
    setError(null);
    setAdded(0);
    const bad = files.map((f) => materialError(f.name, f.size)).find(Boolean);
    if (bad) return setError(bad);
    if (source.trim().length < 3) return setError("Укажите, откуда получены файлы.");
    const rest = [...files];
    let count = 0;
    try {
      while (rest.length) {
        const f = rest[0];
        setProgress(`${f.name}: 0%`);
        const s = await startMaterialAction({ caseId, filename: f.name, size: f.size });
        if (!s.ok) throw new Error(s.error);
        for (let n = 0; n < s.data.parts; n++) {
          await sendPart(s.data.uploadId, n, f.slice(n * MATERIAL_PART_BYTES, (n + 1) * MATERIAL_PART_BYTES));
          setProgress(`${f.name}: ${Math.round(((n + 1) / s.data.parts) * 100)}%`);
        }
        setProgress(`${f.name}: проверяем`);
        const r = await finishMaterialAction({ caseId, uploadId: s.data.uploadId, category, source });
        if (!r.ok) throw new Error(r.error);
        rest.shift();
        count++;
      }
      setSource("");
    } catch (e) {
      setError((e as Error).message);
    }
    setAdded(count);
    setFiles(rest);
    if (!rest.length && input.current) input.current.value = "";
    setProgress(null);
    router.refresh();
  };

  return (
    <Section title="Приложить материалы">
      <p className="text-[13.5px] text-ink-3">
        Для файлов из личной почты, мессенджера или облака: документы, фото, аудио, видео. До {MATERIAL_MAX_BYTES / 1024 / 1024} МБ каждый. Письмо, которое уже пришло на почту комиссии, приобщается из «Разбора почты».
      </p>
      {voting && <p className="mt-2 text-[13px] text-warn">Идёт голосование. Файл появится в деле, но в комплект этого голосования не попадёт: он зафиксирован при открытии.</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Файлы">
          <input ref={input} type="file" multiple accept={MATERIAL_ACCEPT} disabled={!!progress} onChange={(e) => setFiles(Array.from(e.target.files ?? []))} className="block w-full text-[14px] text-ink-2 file:mr-3 file:rounded file:border file:border-line-strong file:bg-surface file:px-3 file:py-1.5 file:text-[13px]" />
        </Field>
        <Field label="Раздел">
          <Select value={category} disabled={!!progress} onChange={(e) => setCategory(e.target.value as typeof category)}>
            <option value="supplement">Дополнения</option>
            <option value="incoming_original">Исходные обращения</option>
            <option value="draft">Проект заключения (Word)</option>
          </Select>
        </Field>
      </div>
      <div className="mt-4">
        <Field label="Откуда получено" hint="Например: письмо заявителя от 22.12.2026 на личную почту председателя">
          <Input name="source" value={source} disabled={!!progress} onChange={(e) => setSource(e.target.value)} />
        </Field>
      </div>
      {files.length > 0 && (
        <ul className="mt-3 space-y-0.5 text-[13px] text-ink-2">
          {files.map((f, i) => <li key={`${i}-${f.name}`}>{f.name} <span className="text-ink-3">{fmtSize(f.size)}</span></li>)}
        </ul>
      )}
      {error && <p role="alert" className="mt-3 text-[13.5px] text-bad">{error}</p>}
      <p role="status" className="mt-3 text-[13.5px] text-ink-2">{progress ?? (added ? `Приложено файлов: ${added}` : "")}</p>
      <div className="mt-2">
        <Button disabled={!!progress || !files.length} onClick={() => void submit()}>{progress ? "Загружаем…" : "Приложить к делу"}</Button>
      </div>
    </Section>
  );
}
