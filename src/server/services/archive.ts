import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { can } from "@/domain/acl";
import {
  archiveTally,
  matchMember,
  parseArchiveFile,
  type ArchiveChoice,
  type ArchiveFileFormat,
  type ArchiveTally,
  type MemberCandidate,
  type MemberMatch,
} from "@/domain/archive";
import type { SessionUser } from "../auth";
import { audit } from "../audit";
import { putImmutable } from "../storage";

/* ───────────── Чтение ───────────── */

export interface ArchiveListRow {
  id: string;
  year: number;
  number: number;
  applicant: string;
  executorName: string | null;
  decision: string | null;
  conclusionNumber: string | null;
  conclusionDate: string | null;
  rounds: number;
  lastVoteAt: Date | null;
  tally: ArchiveTally | null; // итог последнего тура
}

/** Полный список архива — только председатель. */
export async function archiveListFull(u: SessionUser): Promise<ArchiveListRow[] | null> {
  if (!can(u.principal, "archive.read_full")) return null;
  const cases = await db
    .select()
    .from(schema.archiveCases)
    .where(eq(schema.archiveCases.organizationId, u.orgId))
    .orderBy(desc(schema.archiveCases.year), asc(schema.archiveCases.number));
  if (cases.length === 0) return [];
  const rounds = await db
    .select()
    .from(schema.archiveRounds)
    .where(inArray(schema.archiveRounds.archiveCaseId, cases.map((c) => c.id)))
    .orderBy(asc(schema.archiveRounds.roundNo));
  return cases.map((c) => {
    const rs = rounds.filter((r) => r.archiveCaseId === c.id);
    const last = rs[rs.length - 1];
    return {
      id: c.id,
      year: c.year,
      number: c.number,
      applicant: c.applicant,
      executorName: c.executorName,
      decision: c.decision ?? last?.decision ?? null,
      conclusionNumber: c.conclusionNumber,
      conclusionDate: c.conclusionDate,
      rounds: rs.length,
      lastVoteAt: last?.closedAt ?? last?.endsAt ?? last?.startedAt ?? null,
      tally: last ? (last.tally as ArchiveTally) : null,
    };
  });
}

export interface MyArchiveRow {
  caseId: string;
  year: number;
  number: number;
  applicant: string;
  roundNo: number;
  roundsTotal: number;
  votedAt: Date | null;
  startedAt: Date | null;
  choice: ArchiveChoice;
}

/** Участие самого пользователя: номер, заявитель, дата и его собственный голос. Без итогов и чужих голосов. */
export async function myArchiveParticipation(u: SessionUser): Promise<MyArchiveRow[]> {
  if (!can(u.principal, "archive.read_own")) return [];
  const rows = await db
    .select({ vote: schema.archiveVotes, round: schema.archiveRounds, kase: schema.archiveCases })
    .from(schema.archiveVotes)
    .innerJoin(schema.archiveRounds, eq(schema.archiveRounds.id, schema.archiveVotes.roundId))
    .innerJoin(schema.archiveCases, eq(schema.archiveCases.id, schema.archiveRounds.archiveCaseId))
    .where(and(eq(schema.archiveVotes.memberId, u.id), eq(schema.archiveVotes.organizationId, u.orgId)))
    .orderBy(desc(schema.archiveCases.year), asc(schema.archiveCases.number), asc(schema.archiveRounds.roundNo));
  if (rows.length === 0) return [];
  const totals = await db
    .select({ caseId: schema.archiveRounds.archiveCaseId, no: schema.archiveRounds.roundNo })
    .from(schema.archiveRounds)
    .where(inArray(schema.archiveRounds.archiveCaseId, [...new Set(rows.map((r) => r.kase.id))]));
  return rows.map(({ vote, round, kase }) => ({
    caseId: kase.id,
    year: kase.year,
    number: kase.number,
    applicant: kase.applicant,
    roundNo: round.roundNo,
    roundsTotal: totals.filter((t) => t.caseId === kase.id).length,
    votedAt: vote.castAt,
    startedAt: round.startedAt,
    choice: vote.choice as ArchiveChoice,
  }));
}

/** Карточка архивного обращения целиком — только председатель. Для остальных null (как «не найдено»). */
export async function archiveCaseFull(u: SessionUser, id: string) {
  if (!can(u.principal, "archive.read_full")) return null;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const kase = await db.query.archiveCases.findFirst({
    where: and(eq(schema.archiveCases.id, id), eq(schema.archiveCases.organizationId, u.orgId)),
  });
  if (!kase) return null;
  const rounds = await db.select().from(schema.archiveRounds).where(eq(schema.archiveRounds.archiveCaseId, kase.id)).orderBy(asc(schema.archiveRounds.roundNo));
  const votes = rounds.length
    ? await db.select().from(schema.archiveVotes).where(inArray(schema.archiveVotes.roundId, rounds.map((r) => r.id))).orderBy(asc(schema.archiveVotes.memberName))
    : [];
  const events = await db
    .select()
    .from(schema.archiveEvents)
    .where(eq(schema.archiveEvents.archiveCaseId, kase.id))
    .orderBy(asc(schema.archiveEvents.at), asc(schema.archiveEvents.seq));
  const files = await db.select().from(schema.archiveFiles).where(eq(schema.archiveFiles.archiveCaseId, kase.id)).orderBy(asc(schema.archiveFiles.kind), asc(schema.archiveFiles.title));
  return {
    kase,
    rounds: rounds.map((r) => ({ ...r, votes: votes.filter((v) => v.roundId === r.id) })),
    events,
    files,
  };
}

/** Файл архива: только председатель. Ответ для недоступного не отличается от несуществующего. */
export async function archiveFileFor(u: SessionUser, fileId: string) {
  if (!can(u.principal, "archive.read_full")) return null;
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) return null;
  const f = await db.query.archiveFiles.findFirst({
    where: and(eq(schema.archiveFiles.id, fileId), eq(schema.archiveFiles.organizationId, u.orgId)),
  });
  return f ?? null;
}

/* ───────────── Перенос ───────────── */

export interface ImportReportCase {
  number: number;
  applicant: string;
  status: "new" | "exists";
  rounds: { no: number; votes: number; tally: ArchiveTally; unmatched: string[]; ambiguous: string[] }[];
  executor: { name: string | null; matched: boolean };
  events: number;
  files: { path: string; found: boolean; size: number | null }[];
}

export interface ImportReport {
  orgId: string;
  apply: boolean;
  cases: ImportReportCase[];
  problems: string[]; // всё, что не даёт загрузить обращение без вопроса
}

/**
 * Перенос архива в базу платформы. По умолчанию только проверка (apply=false): ничего не пишет.
 * Обращение, уже лежащее в архиве, не перезаписывается. Файлы кладутся в неизменяемое хранилище.
 * readFile — чтение файла по относительному пути из папки переноса (null, если файла нет).
 */
export async function importArchive(opts: {
  orgId: string;
  data: ArchiveFileFormat;
  readFile: (rel: string) => Promise<{ bytes: Uint8Array; mime: string } | null>;
  apply: boolean;
  importedBy: string;
  only?: number[]; // загрузить только эти номера
}): Promise<ImportReport> {
  const { orgId, data, apply } = opts;
  const users: MemberCandidate[] = (
    await db.select({ id: schema.users.id, fullName: schema.users.fullName, email: schema.users.email }).from(schema.users).where(eq(schema.users.organizationId, orgId))
  ).map((x) => ({ id: x.id, fullName: x.fullName, email: x.email }));
  const existing = new Set(
    (
      await db
        .select({ number: schema.archiveCases.number })
        .from(schema.archiveCases)
        .where(and(eq(schema.archiveCases.organizationId, orgId), eq(schema.archiveCases.year, data.year)))
    ).map((r) => r.number),
  );
  const source = data.source ?? "Старая система Комиссии (Apps Script, реестр в Google Таблице)";
  const report: ImportReport = { orgId, apply, cases: [], problems: [] };

  for (const c of data.cases) {
    if (opts.only && !opts.only.includes(c.number)) continue;
    const matches = new Map<string, MemberMatch>();
    const rc: ImportReportCase = {
      number: c.number,
      applicant: c.applicant,
      status: existing.has(c.number) ? "exists" : "new",
      rounds: [],
      executor: { name: c.executor ?? null, matched: false },
      events: c.events.length,
      files: [],
    };
    for (const r of c.rounds) {
      const unmatched: string[] = [];
      const ambiguous: string[] = [];
      for (const v of r.votes) {
        const m = matchMember(v.member, v.email, users);
        matches.set(`${r.no}:${v.member}`, m);
        if (m.how === "none") unmatched.push(v.member);
        if (m.how === "ambiguous") ambiguous.push(v.member);
      }
      rc.rounds.push({ no: r.no, votes: r.votes.length, tally: archiveTally(r.votes), unmatched, ambiguous });
      if (unmatched.length) report.problems.push(`№${c.number}, тур ${r.no}: нет на платформе — ${unmatched.join(", ")} (участник не увидит своё участие)`);
      if (ambiguous.length) report.problems.push(`№${c.number}, тур ${r.no}: несколько совпадений — ${ambiguous.join(", ")}`);
    }
    const exec = c.executor ? matchMember(c.executor, c.executorEmail, users) : null;
    rc.executor.matched = !!exec?.userId;
    const fileBytes = new Map<string, { bytes: Uint8Array; mime: string }>();
    for (const f of c.files) {
      const b = await opts.readFile(f.path);
      rc.files.push({ path: f.path, found: !!b, size: b?.bytes.byteLength ?? null });
      if (b) fileBytes.set(f.path, b);
      else report.problems.push(`№${c.number}: файл не найден в папке переноса — ${f.path}`);
    }
    report.cases.push(rc);

    if (!apply || rc.status === "exists") continue;

    // Файлы — до транзакции: хранилище внешнее, объект неизменяем и повторная запись безопасна.
    const stored = new Map<string, Awaited<ReturnType<typeof putImmutable>>>();
    for (const [p, b] of fileBytes) stored.set(p, await putImmutable(orgId, b.bytes, b.mime));

    await db.transaction(async (tx) => {
      const [kase] = await tx
        .insert(schema.archiveCases)
        .values({
          organizationId: orgId,
          year: data.year,
          number: c.number,
          applicant: c.applicant,
          collegium: c.collegium ?? null,
          rkaNumber: c.rkaNumber ?? null,
          rkaDate: c.rkaDate ?? null,
          receivedAt: c.receivedAt ? new Date(c.receivedAt) : null,
          summary: c.summary ?? null,
          executorName: c.executor ?? null,
          executorId: exec?.userId ?? null,
          decision: c.decision ?? null,
          conclusionNumber: c.conclusionNumber ?? null,
          conclusionDate: c.conclusionDate ?? null,
          measures: c.measures ?? null,
          notes: c.notes ?? null,
          source,
          raw: c.raw,
          importedBy: opts.importedBy,
        })
        .returning();
      const roundIds = new Map<number, string>();
      for (const r of c.rounds) {
        const [row] = await tx
          .insert(schema.archiveRounds)
          .values({
            organizationId: orgId,
            archiveCaseId: kase.id,
            roundNo: r.no,
            roundCode: r.code ?? null,
            startedAt: r.startedAt ? new Date(r.startedAt) : null,
            endsAt: r.endsAt ? new Date(r.endsAt) : null,
            closedAt: r.closedAt ? new Date(r.closedAt) : null,
            tally: archiveTally(r.votes),
            decision: r.decision ?? null,
            notes: r.notes ?? null,
          })
          .returning();
        roundIds.set(r.no, row.id);
        if (r.votes.length) {
          await tx.insert(schema.archiveVotes).values(
            r.votes.map((v) => ({
              organizationId: orgId,
              roundId: row.id,
              memberId: matches.get(`${r.no}:${v.member}`)?.userId ?? null,
              memberName: v.member,
              choice: v.choice,
              castAt: v.castAt ? new Date(v.castAt) : null,
              comment: v.comment ?? null,
            })),
          );
        }
      }
      if (c.events.length) {
        await tx.insert(schema.archiveEvents).values(
          c.events.map((e, i) => ({
            organizationId: orgId,
            archiveCaseId: kase.id,
            at: e.at ? new Date(e.at) : null,
            kind: e.kind,
            title: e.title,
            detail: e.detail ?? null,
            actorLabel: e.actor ?? null,
            seq: i,
          })),
        );
      }
      for (const f of c.files) {
        const s = stored.get(f.path);
        if (!s) continue;
        await tx
          .insert(schema.archiveFiles)
          .values({
            organizationId: orgId,
            archiveCaseId: kase.id,
            roundId: f.round ? (roundIds.get(f.round) ?? null) : null,
            kind: f.kind,
            title: f.title,
            filename: f.path.split("/").pop() ?? f.path,
            blobId: s.id,
            sha256: s.sha256,
            size: s.size,
            mimeType: s.mimeType,
          })
          .onConflictDoNothing();
      }
      await audit(tx, {
        orgId,
        actor: { id: null, type: "service", label: `Перенос архива (${opts.importedBy})` },
        action: "archive.import",
        objectType: "archive_case",
        objectId: kase.id,
        after: { year: data.year, number: c.number, rounds: c.rounds.length, votes: c.rounds.reduce((n, r) => n + r.votes.length, 0), events: c.events.length, files: stored.size },
        basis: source,
      });
    });
  }
  return report;
}

/* ───────────── Перенос из интерфейса администрирования ───────────── */

/** Сколько уже лежит в архиве организации — снимок «до загрузки» для отчёта. */
export async function archiveCounts(orgId: string) {
  const [cases, rounds, votes] = await Promise.all([
    db.select({ id: schema.archiveCases.id }).from(schema.archiveCases).where(eq(schema.archiveCases.organizationId, orgId)),
    db.select({ id: schema.archiveRounds.id }).from(schema.archiveRounds).where(eq(schema.archiveRounds.organizationId, orgId)),
    db.select({ id: schema.archiveVotes.id }).from(schema.archiveVotes).where(eq(schema.archiveVotes.organizationId, orgId)),
  ]);
  return { cases: cases.length, rounds: rounds.length, votes: votes.length };
}

/**
 * Проверка или загрузка файла переноса председателем или техническим администратором.
 * Файлы (заключения PDF) через интерфейс не передаются: только обращения, туры, голоса и события.
 */
export async function importArchiveFromAdmin(u: SessionUser, json: string, apply: boolean) {
  if (!can(u.principal, "admin.members")) return { ok: false as const, error: "Недостаточно полномочий для переноса архива" };
  let input: unknown;
  try {
    input = JSON.parse(json);
  } catch {
    return { ok: false as const, error: "Файл не читается как JSON" };
  }
  const parsed = parseArchiveFile(input);
  if (!parsed.ok || !parsed.data) return { ok: false as const, error: parsed.errors.join("; ") || "Файл переноса не прошёл проверку" };
  const before = await archiveCounts(u.orgId);
  const data = { ...parsed.data, cases: parsed.data.cases.map((c) => ({ ...c, files: [] })) };
  const report = await importArchive({ orgId: u.orgId, data, apply, importedBy: u.fullName, readFile: async () => null });
  const after = apply ? await archiveCounts(u.orgId) : before;
  return { ok: true as const, data: { report, warnings: parsed.warnings, before, after } };
}
