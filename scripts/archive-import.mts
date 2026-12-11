/**
 * Перенос голосований, проведённых до платформы, в раздел «Архив».
 *
 *   npm run archive:import -- ./archive/archive.json            — только проверка, база не меняется
 *   npm run archive:import -- ./archive/archive.json --apply    — запись в базу
 *   npm run archive:import -- ./archive/archive.json --apply --only 1,2,3
 *
 * Файлы (заключения, протоколы) лежат рядом с archive.json; в нём пути к ним относительные.
 * Уже перенесённые обращения не перезаписываются. Формат — scripts/archive-template/archive.example.json.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
const onlyArg = args[args.indexOf("--only") + 1];
const only = args.includes("--only") && onlyArg ? onlyArg.split(",").map((x) => Number(x.trim())).filter(Number.isInteger) : undefined;
if (!file) {
  console.error("Укажите путь к archive.json");
  process.exit(2);
}

const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".txt": "text/plain",
  ".eml": "message/rfc822",
};

const { parseArchiveFile } = await import("../src/domain/archive");
const parsed = parseArchiveFile(JSON.parse(await readFile(file, "utf8")));
for (const w of parsed.warnings) console.log(`Предупреждение: ${w}`);
if (!parsed.ok || !parsed.data) {
  for (const e of parsed.errors) console.error(`Ошибка: ${e}`);
  process.exit(1);
}

const { db, schema, sqlClient } = await import("../src/db/client");
const { importArchive } = await import("../src/server/services/archive");
const orgs = await db.select({ id: schema.organizations.id }).from(schema.organizations);
const orgId = process.env.ARCHIVE_ORG_ID ?? (orgs.length === 1 ? orgs[0].id : null);
if (!orgId) {
  console.error("В базе несколько организаций: укажите ARCHIVE_ORG_ID");
  process.exit(2);
}

const base = path.dirname(path.resolve(file));
const report = await importArchive({
  orgId,
  data: parsed.data,
  apply,
  only,
  importedBy: process.env.ARCHIVE_IMPORTED_BY ?? "скрипт переноса",
  readFile: async (rel) => {
    const abs = path.resolve(base, rel);
    if (!abs.startsWith(base + path.sep)) return null;
    try {
      const bytes = new Uint8Array(await readFile(abs));
      return { bytes, mime: MIME[path.extname(abs).toLowerCase()] ?? "application/octet-stream" };
    } catch {
      return null;
    }
  },
});

console.log(apply ? "\nЗАПИСЬ В БАЗУ" : "\nПРОВЕРКА (база не менялась; для записи добавьте --apply)");
for (const c of report.cases) {
  const rounds = c.rounds.map((r) => `тур ${r.no}: за ${r.tally.for}, против ${r.tally.against}, возд. ${r.tally.abstain}, не голос. ${r.tally.none}`).join("; ");
  const files = c.files.length ? `, файлов ${c.files.filter((f) => f.found).length} из ${c.files.length}` : "";
  console.log(`№${c.number} ${c.applicant} — ${c.status === "exists" ? "уже в архиве, пропущено" : apply ? "перенесено" : "будет перенесено"}. ${rounds}. Событий ${c.events}${files}.`);
}
if (report.problems.length) {
  console.log("\nТребует внимания:");
  for (const p of report.problems) console.log(`- ${p}`);
}
await sqlClient.end();
process.exit(0);
