/**
 * Архив голосований, проведённых до платформы (старая система Комиссии).
 * Здесь только правила без побочных эффектов: проверка файла переноса, приведение голосов
 * к единому виду, подсчёт итогов и сопоставление членов Комиссии с участниками платформы.
 */

export type ArchiveChoice = "for" | "against" | "abstain" | "none";

export const ARCHIVE_CHOICE_LABEL: Record<ArchiveChoice, string> = {
  for: "За",
  against: "Против",
  abstain: "Воздержался",
  none: "Голос не подан",
};

export const ARCHIVE_FILE_KINDS = ["conclusion", "protocol", "material", "letter", "other"] as const;
export type ArchiveFileKind = (typeof ARCHIVE_FILE_KINDS)[number];

export const ARCHIVE_FILE_KIND_LABEL: Record<ArchiveFileKind, string> = {
  conclusion: "Заключение",
  protocol: "Протокол",
  material: "Материалы",
  letter: "Письмо",
  other: "Другое",
};

export interface ArchiveVoteInput {
  member: string;
  email?: string | null;
  choice: ArchiveChoice;
  castAt?: string | null;
  comment?: string | null;
}

export interface ArchiveRoundInput {
  no: number;
  code?: string | null;
  startedAt?: string | null;
  endsAt?: string | null;
  closedAt?: string | null;
  decision?: string | null;
  notes?: string | null;
  votes: ArchiveVoteInput[];
}

export interface ArchiveEventInput {
  at?: string | null;
  kind: string;
  title: string;
  detail?: string | null;
  actor?: string | null;
}

export interface ArchiveFileInput {
  path: string;
  kind: ArchiveFileKind;
  title: string;
  round?: number | null;
}

export interface ArchiveCaseInput {
  number: number;
  applicant: string;
  collegium?: string | null;
  rkaNumber?: string | null;
  rkaDate?: string | null;
  receivedAt?: string | null;
  summary?: string | null;
  executor?: string | null;
  executorEmail?: string | null;
  decision?: string | null;
  conclusionNumber?: string | null;
  conclusionDate?: string | null;
  measures?: string | null;
  notes?: string | null;
  rounds: ArchiveRoundInput[];
  events: ArchiveEventInput[];
  files: ArchiveFileInput[];
  raw: Record<string, unknown>;
}

export interface ArchiveFileFormat {
  year: number;
  source?: string | null;
  cases: ArchiveCaseInput[];
}

const CHOICES: Record<string, ArchiveChoice> = {
  "за": "for",
  for: "for",
  "против": "against",
  against: "against",
  "воздержался": "abstain",
  "воздержалась": "abstain",
  "воздержался(ась)": "abstain",
  abstain: "abstain",
  "": "none",
  none: "none",
  "-": "none",
  "—": "none",
  "не голосовал": "none",
  "не голосовала": "none",
  "голос не подан": "none",
};

/** «За» / «Против» / «Воздержался» / пусто → единый код. Неизвестное значение — null. */
export function normalizeChoice(v: unknown): ArchiveChoice | null {
  const s = String(v ?? "").trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
  return s in CHOICES ? CHOICES[s] : null;
}

/** Нормализация ФИО для сравнения: регистр, ё/е, точки, лишние пробелы. */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** «Тулегенов Артур Куанышевич» → «тулегенов а к»; «Тулегенов А.К.» → «тулегенов а к». */
export function nameKey(s: string): string {
  const parts = normalizeName(s).split(" ").filter(Boolean);
  if (parts.length === 0) return "";
  return [parts[0], ...parts.slice(1).map((p) => p[0])].join(" ");
}

export interface MemberCandidate {
  id: string;
  fullName: string;
  email: string;
}

export type MemberMatch = { userId: string; how: "email" | "name" | "initials" } | { userId: null; how: "none" | "ambiguous" };

/** Сопоставление голосовавшего с участником платформы: адрес, полное ФИО, затем фамилия с инициалами. */
export function matchMember(name: string, email: string | null | undefined, users: MemberCandidate[]): MemberMatch {
  const e = email?.trim().toLowerCase();
  if (e) {
    const byEmail = users.filter((u) => u.email.trim().toLowerCase() === e);
    if (byEmail.length === 1) return { userId: byEmail[0].id, how: "email" };
  }
  const n = normalizeName(name);
  const byName = users.filter((u) => normalizeName(u.fullName) === n);
  if (byName.length === 1) return { userId: byName[0].id, how: "name" };
  if (byName.length > 1) return { userId: null, how: "ambiguous" };
  const k = nameKey(name);
  if (!k || k.split(" ").length < 2) return { userId: null, how: "none" };
  const byKey = users.filter((u) => nameKey(u.fullName) === k);
  if (byKey.length === 1) return { userId: byKey[0].id, how: "initials" };
  return { userId: null, how: byKey.length > 1 ? "ambiguous" : "none" };
}

export interface ArchiveTally {
  for: number;
  against: number;
  abstain: number;
  none: number;
  invited: number;
  voted: number;
}

export function archiveTally(votes: { choice: ArchiveChoice | string }[]): ArchiveTally {
  const t: ArchiveTally = { for: 0, against: 0, abstain: 0, none: 0, invited: votes.length, voted: 0 };
  for (const v of votes) {
    const c = (["for", "against", "abstain"].includes(v.choice) ? v.choice : "none") as ArchiveChoice;
    t[c] += 1;
  }
  t.voted = t.for + t.against + t.abstain;
  return t;
}

/* ───────────── Проверка файла переноса ───────────── */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function str(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function dateOnly(v: unknown, where: string, errors: string[]): string | null {
  const s = str(v);
  if (!s) return null;
  if (!ISO_DATE.test(s)) {
    errors.push(`${where}: дата должна быть в виде ГГГГ-ММ-ДД, получено «${s}»`);
    return null;
  }
  return s;
}

function moment(v: unknown, where: string, errors: string[]): string | null {
  const s = str(v)?.replace(/^(\d{4}-\d{2}-\d{2}) (\d)/, "$1T$2");
  if (!s) return null;
  // Время без пояса считается временем Алматы (UTC+5), как в письмах старой системы.
  const withZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : ISO_DATE.test(s) ? `${s}T00:00:00+05:00` : `${s}+05:00`;
  const d = new Date(withZone);
  if (Number.isNaN(d.getTime())) {
    errors.push(`${where}: не удалось прочитать дату и время «${s}»`);
    return null;
  }
  return d.toISOString();
}

export interface ParsedArchive {
  ok: boolean;
  errors: string[];
  warnings: string[];
  data: ArchiveFileFormat | null;
}

/** Проверка и приведение файла переноса. Ошибки останавливают перенос, предупреждения — нет. */
export function parseArchiveFile(input: unknown): ParsedArchive {
  const errors: string[] = [];
  const warnings: string[] = [];
  const root = (input ?? {}) as Record<string, unknown>;
  const year = Number(root.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) errors.push("Не указан год (year)");
  const rawCases = Array.isArray(root.cases) ? root.cases : [];
  if (rawCases.length === 0) errors.push("Нет ни одного обращения (cases)");

  const seen = new Set<number>();
  const cases: ArchiveCaseInput[] = [];
  rawCases.forEach((rc, i) => {
    const c = (rc ?? {}) as Record<string, unknown>;
    const number = Number(c.number);
    const at = `Обращение ${Number.isInteger(number) ? `№${number}` : `#${i + 1}`}`;
    if (!Number.isInteger(number) || number < 1) {
      errors.push(`${at}: не указан номер обращения`);
      return;
    }
    if (seen.has(number)) errors.push(`${at}: номер повторяется`);
    seen.add(number);
    const applicant = str(c.applicant);
    if (!applicant) errors.push(`${at}: не указан заявитель`);

    const rounds: ArchiveRoundInput[] = [];
    const rawRounds = Array.isArray(c.rounds) ? c.rounds : [];
    if (rawRounds.length === 0) warnings.push(`${at}: нет ни одного тура голосования`);
    const roundNos = new Set<number>();
    rawRounds.forEach((rr, j) => {
      const r = (rr ?? {}) as Record<string, unknown>;
      const no = r.no === undefined ? j + 1 : Number(r.no);
      const rat = `${at}, тур ${no}`;
      if (!Number.isInteger(no) || no < 1) {
        errors.push(`${at}: неверный номер тура`);
        return;
      }
      if (roundNos.has(no)) errors.push(`${rat}: номер тура повторяется`);
      roundNos.add(no);
      const votes: ArchiveVoteInput[] = [];
      const names = new Set<string>();
      (Array.isArray(r.votes) ? r.votes : []).forEach((rv, k) => {
        const v = (rv ?? {}) as Record<string, unknown>;
        const member = str(v.member);
        if (!member) {
          errors.push(`${rat}: голос №${k + 1} без ФИО`);
          return;
        }
        const nk = normalizeName(member);
        if (names.has(nk)) errors.push(`${rat}: ${member} указан дважды`);
        names.add(nk);
        const choice = normalizeChoice(v.choice);
        if (!choice) {
          errors.push(`${rat}: у ${member} неизвестный вариант «${String(v.choice)}» (нужно «За», «Против», «Воздержался» или пусто)`);
          return;
        }
        votes.push({
          member,
          email: str(v.email),
          choice,
          castAt: moment(v.castAt, `${rat}, ${member}`, errors),
          comment: str(v.comment),
        });
      });
      if (votes.length === 0) warnings.push(`${rat}: нет голосов`);
      rounds.push({
        no,
        code: str(r.code),
        startedAt: moment(r.startedAt, `${rat}, начало`, errors),
        endsAt: moment(r.endsAt, `${rat}, окончание`, errors),
        closedAt: moment(r.closedAt, `${rat}, закрытие`, errors),
        decision: str(r.decision),
        notes: str(r.notes),
        votes,
      });
    });

    const events: ArchiveEventInput[] = [];
    (Array.isArray(c.events) ? c.events : []).forEach((re, k) => {
      const e = (re ?? {}) as Record<string, unknown>;
      const title = str(e.title);
      if (!title) {
        errors.push(`${at}: событие №${k + 1} без названия`);
        return;
      }
      events.push({ at: moment(e.at, `${at}, событие «${title}»`, errors), kind: str(e.kind) ?? "event", title, detail: str(e.detail), actor: str(e.actor) });
    });

    const files: ArchiveFileInput[] = [];
    (Array.isArray(c.files) ? c.files : []).forEach((rf, k) => {
      const f = (rf ?? {}) as Record<string, unknown>;
      const path = str(f.path);
      if (!path || path.includes("..") || path.startsWith("/")) {
        errors.push(`${at}: файл №${k + 1} — путь должен быть относительным, внутри папки переноса`);
        return;
      }
      const kind = (str(f.kind) ?? "other") as ArchiveFileKind;
      if (!ARCHIVE_FILE_KINDS.includes(kind)) errors.push(`${at}: файл ${path} — неизвестный вид «${kind}»`);
      const round = f.round === undefined || f.round === null ? null : Number(f.round);
      if (round !== null && !roundNos.has(round)) errors.push(`${at}: файл ${path} ссылается на несуществующий тур ${round}`);
      files.push({ path, kind, title: str(f.title) ?? path.split("/").pop() ?? path, round });
    });

    cases.push({
      number,
      applicant: applicant ?? "",
      collegium: str(c.collegium),
      rkaNumber: str(c.rkaNumber),
      rkaDate: dateOnly(c.rkaDate, `${at}, дата письма РКА`, errors),
      receivedAt: moment(c.receivedAt, `${at}, поступление`, errors),
      summary: str(c.summary),
      executor: str(c.executor),
      executorEmail: str(c.executorEmail),
      decision: str(c.decision),
      conclusionNumber: str(c.conclusionNumber),
      conclusionDate: dateOnly(c.conclusionDate, `${at}, дата заключения`, errors),
      measures: str(c.measures),
      notes: str(c.notes),
      rounds: rounds.sort((a, b) => a.no - b.no),
      events,
      files,
      raw: c.raw && typeof c.raw === "object" && !Array.isArray(c.raw) ? (c.raw as Record<string, unknown>) : {},
    });
  });

  const ok = errors.length === 0;
  return { ok, errors, warnings, data: ok ? { year, source: str(root.source), cases: cases.sort((a, b) => a.number - b.number) } : null };
}
