import { requireUser } from "@/server/auth";
import { can } from "@/domain/acl";
import { Notice } from "@/components/ui";
import { archiveCounts } from "@/server/services/archive";
import { ArchiveImportForm } from "./import-form";

export const metadata = { title: "Перенос архива" };

export default async function ArchiveImportPage() {
  const u = await requireUser();
  if (!can(u.principal, "admin.members")) return <Notice tone="warn" title="Раздел доступен председателю и техническому администратору" />;
  const counts = await archiveCounts(u.orgId);
  return (
    <div className="max-w-[880px] space-y-6">
      <div className="rounded-md bg-sunken px-4 py-3 text-[13.5px] text-ink-2">
        <p>
          Сейчас в архиве: <span className="tnum font-medium text-ink">{counts.cases}</span> обращений, {counts.rounds} туров, {counts.votes} голосов.
        </p>
        <p className="mt-0.5">Голосования, проведённые до платформы, переносятся из файла archive.json. Сначала платформа проверяет файл и ничего не записывает. Уже перенесённые обращения не перезаписываются.</p>
      </div>
      <ArchiveImportForm />
    </div>
  );
}
