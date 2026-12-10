import "server-only";
import JSZip from "jszip";

/**
 * Оформление заключения по шаблону Комиссии №4 (как в практике: заключение №4 Сапаргалиева,
 * затем №2, №5, №6, №8, №9). Текст исполнителя не меняется — меняется только оформление:
 *
 *   блок «Утверждаю» справа (председатель, дата утверждения)
 *   З А К Л Ю Ч Е Н И Е  № N  (KK: Қ О Р Ы Т Ы Н Д Ы  № N), подзаголовок «по обращению адвоката …»
 *   город ⟶ дата (правая табуляция), основной текст 14 pt Times New Roman, абзацный отступ 1,25 см
 *   подпись «Член Комиссии … Фамилия И.О.», QR 30 мм по центру, номер страницы вверху по центру
 *   поля: верх/низ 20 мм, слева 30 мм, справа 15 мм (A4).
 *
 * Разбор исходного DOCX — прямой по word/document.xml (абзацы, runs, жирный/курсив/подчёркивание,
 * табуляции, переносы, нумерация списков переводится в текстовые метки). Таблицы переносятся как есть.
 * После сборки проверяется, что весь основной текст исполнителя присутствует в новом документе.
 */

export interface Tpl4Input {
  source: Uint8Array;
  lang: "ru" | "kk";
  /** Номер заключения для заголовка: «9», «9/01». */
  number: string;
  /** Дата утверждения (YYYY-MM-DD). */
  approvedDate: string;
  chairFullName: string;
  /** Заявитель — для подзаголовка, если в проекте его нет. */
  applicant: string;
  /** Исполнитель — для подписи, если в проекте её нет. */
  executorFullName?: string | null;
  /** Коллективное поручение: все исполнители (первым — ответственный) — для подписей, если в проекте их нет. */
  executorFullNames?: string[];
  supplementary?: boolean;
  /** PNG QR-кода; без него абзац QR не добавляется (PDF ставит QR сам). */
  qrPng?: Uint8Array | null;
  title?: string;
}

export interface Tpl4Result {
  bytes: Uint8Array;
  /** Сколько абзацев основного текста перенесено. */
  bodyParagraphs: number;
  detected: { title: boolean; city: boolean; signature: boolean };
  /** Подзаголовок («по обращению адвоката …») — из него берётся заявитель для сопроводительного письма. */
  sub: string[];
  issues: string[];
}

/** Заявитель в родительном падеже для письма: из подзаголовка заключения. */
export function applicantFromSub(sub: string[], lang: "ru" | "kk") {
  const s = sub.join(" ").replace(/\s+/g, " ").trim();
  return lang === "kk" ? s.replace(/\s*өтініші\s+бойынша\.?$/i, "").trim() : s.replace(/^по\s+обращению\s+адвоката\s+/i, "").replace(/\.$/, "").trim();
}

interface RunT {
  t: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
}

interface Seg {
  kind: "p" | "tbl";
  xml?: string;
  runs: RunT[];
  text: string;
  jc: string;
  bold: boolean;
  num?: { id: string; lvl: number };
  img: boolean;
  pageBreak: boolean;
}

const MONTHS_RU = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const MONTHS_KK = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];

export function dateWords(iso: string, lang: "ru" | "kk") {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return lang === "kk" ? `${y} жылғы ${d} ${MONTHS_KK[m - 1]}` : `${d} ${MONTHS_RU[m - 1]} ${y}`;
}

/** «Тулегенов Артур Куанышевич» → RU «Тулегенов А.К.», KK «А.К. Тулегенов». */
export function shortName(full: string, lang: "ru" | "kk") {
  const p = full.trim().split(/\s+/);
  if (p.length < 2) return full.trim();
  const ini = p.slice(1).map((x) => `${x[0]}.`).join("");
  return lang === "kk" ? `${ini} ${p[0]}` : `${p[0]} ${ini}`;
}

/** «009» → «9», «009/01» → «9/01». */
export function displayNumber(n: string) {
  return n.replace(/^0+(\d)/, "$1");
}

const dec = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const on = (rp: string, tag: string) => new RegExp(`<w:${tag}(?:\\s+w:val="(?:1|true|on|single|double|thick)")?\\s*/>`).test(rp) && !new RegExp(`<w:${tag}\\s+w:val="(?:0|false|off|none)"`).test(rp);

/* ── Нумерация исходного документа → текстовые метки ── */

interface Lvl {
  fmt: string;
  text: string;
  start: number;
}

function parseNumbering(xml: string | null) {
  const abs = new Map<string, Map<number, Lvl>>();
  const nums = new Map<string, string>();
  if (!xml) return { abs, nums };
  for (const a of xml.match(/<w:abstractNum [\s\S]*?<\/w:abstractNum>/g) ?? []) {
    const id = a.match(/w:abstractNumId="(\d+)"/)?.[1];
    if (!id) continue;
    const lv = new Map<number, Lvl>();
    for (const l of a.match(/<w:lvl [\s\S]*?<\/w:lvl>/g) ?? []) {
      const il = Number(l.match(/w:ilvl="(\d+)"/)?.[1] ?? 0);
      lv.set(il, { fmt: l.match(/<w:numFmt w:val="([^"]+)"/)?.[1] ?? "decimal", text: dec(l.match(/<w:lvlText w:val="([^"]*)"/)?.[1] ?? "%1."), start: Number(l.match(/<w:start w:val="(\d+)"/)?.[1] ?? 1) });
    }
    abs.set(id, lv);
  }
  for (const n of xml.match(/<w:num w:numId="\d+"[\s\S]*?<\/w:num>/g) ?? []) {
    const id = n.match(/w:numId="(\d+)"/)?.[1];
    const a = n.match(/<w:abstractNumId w:val="(\d+)"/)?.[1];
    if (id && a) nums.set(id, a);
  }
  return { abs, nums };
}

const ROMAN: [number, string][] = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
const roman = (n: number) => ROMAN.reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, "");
const RU_LETTERS = "абвгдежзиклмнопрстуфхцчшщэюя";

function fmtNum(n: number, fmt: string) {
  switch (fmt) {
    case "upperRoman": return roman(n);
    case "lowerRoman": return roman(n).toLowerCase();
    case "upperLetter": return String.fromCharCode(64 + (((n - 1) % 26) + 1));
    case "lowerLetter": return String.fromCharCode(96 + (((n - 1) % 26) + 1));
    case "russianLower": return RU_LETTERS[(n - 1) % RU_LETTERS.length];
    case "russianUpper": return RU_LETTERS[(n - 1) % RU_LETTERS.length].toUpperCase();
    case "none": return "";
    default: return String(n);
  }
}

class Labeler {
  private counters = new Map<string, number[]>();
  constructor(private n: ReturnType<typeof parseNumbering>) {}
  label(numId: string, lvl: number): string {
    const absId = this.n.nums.get(numId);
    const lv = absId ? this.n.abs.get(absId) : undefined;
    const def = lv?.get(lvl) ?? { fmt: "decimal", text: `%${lvl + 1}.`, start: 1 };
    if (def.fmt === "bullet") return "–";
    const key = absId ?? numId;
    const c = this.counters.get(key) ?? [];
    for (let k = 0; k <= lvl; k++) if (c[k] == null) c[k] = (lv?.get(k)?.start ?? 1) - (k === lvl ? 1 : 0);
    c[lvl] += 1;
    c.length = lvl + 1;
    this.counters.set(key, c);
    return def.text.replace(/%(\d)/g, (_, d) => fmtNum(c[Number(d) - 1] ?? 1, lv?.get(Number(d) - 1)?.fmt ?? "decimal"));
  }
}

/* ── Разбор document.xml ── */

function parseBody(xml: string): Seg[] {
  const body = xml.slice(xml.indexOf("<w:body>") + 8, xml.lastIndexOf("<w:sectPr") > 0 ? xml.lastIndexOf("<w:sectPr") : xml.lastIndexOf("</w:body>"));
  const out: Seg[] = [];
  // Верхний уровень: абзацы и таблицы (таблицы целиком, вложенные абзацы не разбираются).
  const re = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g;
  let m: RegExpExecArray | null;
  let depthGuard = 0;
  while ((m = re.exec(body))) {
    let chunk = m[0];
    if (chunk.startsWith("<w:tbl>")) {
      // Вложенные таблицы: расширяем до парного закрытия.
      let open = (chunk.match(/<w:tbl>/g) ?? []).length;
      let close = (chunk.match(/<\/w:tbl>/g) ?? []).length;
      while (open > close && depthGuard++ < 50) {
        const next = body.indexOf("</w:tbl>", m.index + chunk.length);
        if (next < 0) break;
        chunk = body.slice(m.index, next + 8);
        open = (chunk.match(/<w:tbl>/g) ?? []).length;
        close = (chunk.match(/<\/w:tbl>/g) ?? []).length;
      }
      re.lastIndex = m.index + chunk.length;
      const text = (chunk.match(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g) ?? []).map((x) => dec(x.replace(/<[^>]+>/g, ""))).join(" ");
      out.push({ kind: "tbl", xml: chunk.replace(/ w:rsid\w*="[0-9A-Fa-f]+"/g, ""), runs: [], text, jc: "", bold: false, img: /<w:drawing>/.test(chunk), pageBreak: false });
      continue;
    }
    if (chunk === "<w:p/>") {
      out.push({ kind: "p", runs: [], text: "", jc: "", bold: false, img: false, pageBreak: false });
      continue;
    }
    const pPr = chunk.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
    const jc = pPr.match(/<w:jc w:val="(\w+)"/)?.[1] ?? "";
    const numId = pPr.match(/<w:numId w:val="(\d+)"/)?.[1];
    const ilvl = Number(pPr.match(/<w:ilvl w:val="(\d+)"/)?.[1] ?? 0);
    const pBold = /<w:rPr>[\s\S]*?<\/w:rPr>/.test(pPr) && on(pPr.match(/<w:rPr>[\s\S]*?<\/w:rPr>/)![0], "b");
    const seg: Seg = { kind: "p", runs: [], text: "", jc, bold: false, num: numId && numId !== "0" ? { id: numId, lvl: ilvl } : undefined, img: false, pageBreak: false };
    const rest = chunk.replace(pPr, "");
    for (const r of rest.match(/<w:r[ >][\s\S]*?<\/w:r>|<w:r\/>/g) ?? []) {
      const rPr = r.match(/<w:rPr>[\s\S]*?<\/w:rPr>/)?.[0] ?? "";
      const st = { b: on(rPr, "b"), i: on(rPr, "i"), u: /<w:u w:val="(?!none)/.test(rPr) };
      const inner = r.replace(rPr, "");
      const tre = /<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br[^>]*\/>|<w:cr\/>|<w:drawing>|<w:pict>|<w:noBreakHyphen\/>|<w:softHyphen\/>/g;
      let t: RegExpExecArray | null;
      while ((t = tre.exec(inner))) {
        const x = t[0];
        if (x.startsWith("<w:tab")) seg.runs.push({ t: "\t", ...st });
        else if (x.startsWith("<w:br") && /w:type="page"/.test(x)) seg.pageBreak = true;
        else if (x.startsWith("<w:br") || x === "<w:cr/>") seg.runs.push({ t: "\n", ...st });
        else if (x === "<w:drawing>" || x === "<w:pict>") seg.img = true;
        else if (x === "<w:noBreakHyphen/>") seg.runs.push({ t: "‑", ...st });
        else if (x === "<w:softHyphen/>") continue;
        else seg.runs.push({ t: dec(t[1]), ...st });
      }
    }
    seg.text = seg.runs.map((r) => r.t).join("");
    const visible = seg.runs.filter((r) => r.t.trim());
    seg.bold = visible.length > 0 ? visible.every((r) => r.b) : pBold;
    out.push(seg);
  }
  return out;
}

const squash = (s: string) => s.replace(/[\s ]+/g, "").toUpperCase();
const TITLE_RE = /^(ДОПОЛНИТЕЛЬНОЕ)?(ЗАКЛЮЧЕНИЕ|ҚОСЫМШАҚОРЫТЫНДЫ|ҚОРЫТЫНДЫ)/;
const CITY_RE = /(г\.|город|қаласы|Астана|Алматы|Шымкент|Тараз|Ураль|Орал|Акт[оө]бе|Ақтөбе|Атырау|Караганд|Қарағанды|Павлодар|Кокшетау|Көкшетау|Костанай|Қостанай|Петропавл|Семей|Усть|Өскемен|Талдыкорган|Талдықорған|Туркестан|Түркістан|Жезказган|Жезқазған|Кызылорда|Қызылорда|Актау|Ақтау|Конаев|Қонаев)/i;
const SIGN_RE = /^(Член\s+Комиссии|Комиссия\s+мүшесі|Исполнитель|Орындаушы|Член\s+комиссии)/i;

/* ── Сборка ── */

const SZ = '<w:sz w:val="28"/><w:szCs w:val="28"/>';
const R = (r: RunT) =>
  `<w:r><w:rPr>${r.b ? '<w:b w:val="1"/><w:bCs w:val="1"/>' : ""}${r.i ? '<w:i w:val="1"/><w:iCs w:val="1"/>' : ""}${r.u ? '<w:u w:val="single"/>' : ""}${SZ}</w:rPr>${r.t
    .split(/(\t|\n)/)
    .map((x) => (x === "\t" ? "<w:tab/>" : x === "\n" ? "<w:br/>" : x ? `<w:t xml:space="preserve">${esc(x)}</w:t>` : ""))
    .join("")}</w:r>`;

interface POpt {
  runs?: RunT[];
  jc?: string;
  b?: boolean;
  keep?: boolean;
  ind?: string;
  tabs?: string;
  pageBreakBefore?: boolean;
}
const P = (o: POpt) =>
  `<w:p><w:pPr>${o.keep ? "<w:keepNext/>" : ""}${o.pageBreakBefore ? "<w:pageBreakBefore/>" : ""}${o.tabs ?? ""}<w:spacing w:line="240" w:lineRule="auto"/>${o.ind ?? ""}${o.jc ? `<w:jc w:val="${o.jc}"/>` : ""}<w:rPr>${o.b ? '<w:b w:val="1"/><w:bCs w:val="1"/>' : ""}${SZ}</w:rPr></w:pPr>${(o.runs ?? []).map(R).join("")}</w:p>`;

function norm(runs: RunT[]): RunT[] {
  const out: RunT[] = [];
  for (const r of runs) {
    const t = r.t.replace(/ {2,}/g, " ");
    if (!t) continue;
    const l = out[out.length - 1];
    if (l && !!l.b === !!r.b && !!l.i === !!r.i && !!l.u === !!r.u) l.t += t;
    else out.push({ ...r, t });
  }
  if (out.length) {
    out[0].t = out[0].t.replace(/^[\s\t]+/, "");
    out[out.length - 1].t = out[out.length - 1].t.replace(/[\s\t]+$/, "");
  }
  return out.filter((r) => r.t);
}

const IND_APPROVE = '<w:ind w:left="4678" w:firstLine="0"/>';
const IND_BODY = '<w:ind w:firstLine="709"/>';
const RIGHT_TAB = '<w:tabs><w:tab w:val="right" w:pos="9355"/></w:tabs>';

export async function buildConclusionTpl4Docx(input: Tpl4Input): Promise<Tpl4Result> {
  const kk = input.lang === "kk";
  const issues: string[] = [];
  const zin = await JSZip.loadAsync(input.source).catch(() => null);
  const docXml = zin ? await zin.file("word/document.xml")?.async("string") : null;
  if (!docXml) throw new Error("Файл Word не читается: нет word/document.xml");
  const numbering = parseNumbering((await zin!.file("word/numbering.xml")?.async("string")) ?? null);
  const segs = parseBody(docXml);
  const labeler = new Labeler(numbering);

  // Метки нумерации — в текст (как видел исполнитель), сами списки не переносятся.
  for (const s of segs) {
    if (s.kind !== "p" || !s.num) continue;
    if (!s.text.trim()) continue;
    const lab = labeler.label(s.num.id, s.num.lvl);
    if (lab) s.runs.unshift({ t: `${lab} `, b: s.bold });
    s.text = s.runs.map((r) => r.t).join("");
  }

  const nonEmpty = (i: number) => segs[i] && (segs[i].kind === "tbl" || segs[i].text.trim() !== "");
  // Заголовок проекта
  let titleIdx = -1;
  for (let i = 0; i < Math.min(segs.length, 30); i++) if (segs[i].kind === "p" && TITLE_RE.test(squash(segs[i].text)) && segs[i].text.trim().length < 120) { titleIdx = i; break; }
  let sub: string[] = [];
  let bodyStart = 0;
  let cityText: string | null = null;
  if (titleIdx >= 0) {
    let i = titleIdx + 1;
    // Строка «№ …» отдельной строкой после заголовка — часть заголовка.
    while (i < segs.length && segs[i].kind === "p" && (/^№\s*[\d_ ]*$/.test(segs[i].text.trim()) || !segs[i].text.trim()) && i < titleIdx + 3) i++;
    while (i < segs.length && segs[i].kind === "p" && segs[i].text.trim() && (segs[i].jc === "center" || segs[i].bold) && sub.length < 5 && !(CITY_RE.test(segs[i].text) && /\d{4}|\t/.test(segs[i].text) && segs[i].text.length < 100)) {
      sub.push(segs[i].text.replace(/\s+/g, " ").trim());
      i++;
    }
    while (i < segs.length && !nonEmpty(i)) i++;
    if (i < segs.length && segs[i].kind === "p" && segs[i].text.trim().length < 100 && CITY_RE.test(segs[i].text) && (/\t|\s{2,}/.test(segs[i].text.trim()) || /\d{4}/.test(segs[i].text))) {
      cityText = segs[i].text;
      i++;
    }
    bodyStart = i;
  } else {
    issues.push("В проекте не найден заголовок «ЗАКЛЮЧЕНИЕ» — заголовок и подзаголовок составлены по данным дела");
  }
  if (!sub.length) sub = [kk ? `адвокат ${input.applicant} өтініші бойынша` : `по обращению адвоката ${input.applicant}`];

  // Подпись исполнителя — последний абзац «Член Комиссии …»
  let end = segs.length - 1;
  while (end >= bodyStart && !nonEmpty(end)) end--;
  let signIdx = -1;
  for (let i = end; i >= Math.max(bodyStart, end - 6); i--) if (segs[i].kind === "p" && SIGN_RE.test(segs[i].text.trim())) { signIdx = i; break; }
  const defLabel = kk ? "Комиссия мүшесі" : "Член Комиссии";
  // Подписи: одна или несколько подряд (коллективное поручение — подписывает каждый исполнитель).
  const signs: { label: string; name: string }[] = [];
  let signStart = signIdx;
  const parseSign = (i: number) => {
    const t = segs[i].text.trim();
    const parts = t.split(/\t+|\s{3,}/).map((x) => x.trim()).filter(Boolean);
    if (parts.length >= 2) return { label: parts[0], name: parts[parts.length - 1] };
    const name = t.replace(SIGN_RE, "").trim();
    return { label: name ? t.slice(0, t.length - name.length).trim() || defLabel : t, name: name || (nonEmpty(i + 1) && i + 1 <= end && !SIGN_RE.test(segs[i + 1].text.trim()) ? segs[i + 1].text.trim() : "") };
  };
  if (signIdx >= 0) {
    signs.unshift(parseSign(signIdx));
    for (let i = signIdx - 1; i >= bodyStart; i--) {
      if (!nonEmpty(i)) continue;
      if (segs[i].kind === "p" && SIGN_RE.test(segs[i].text.trim())) {
        signs.unshift(parseSign(i));
        signStart = i;
      } else if (segs[i].kind === "p" && /^(Члены\s+Комиссии|Комиссия\s+мүшелері|Исполнители|Орындаушылар):?$/i.test(segs[i].text.trim())) {
        signStart = i;
      } else break;
    }
  }
  const bodyEnd = signIdx >= 0 ? signStart - 1 : end;
  if (!signs.length) {
    const names = input.executorFullNames?.length ? input.executorFullNames : input.executorFullName ? [input.executorFullName] : [];
    for (const n of names) signs.push({ label: defLabel, name: shortName(n, input.lang) });
  }
  if (!signs.length) signs.push({ label: defLabel, name: "" });
  const signName = signs.map((x) => x.name).join("");

  const out: string[] = [];
  const add = (o: POpt) => out.push(P(o));
  const chairShort = shortName(input.chairFullName, input.lang);
  const date = dateWords(input.approvedDate, input.lang);
  const approve = kk
    ? ["БЕКІТЕМІН", "Адвокаттардың кәсіби", "құқықтарын қорғау жөніндегі", "комиссиясының төрағасы", chairShort, date]
    : ["Утверждаю", "Председатель Комиссии по защите ", "профессиональных прав адвокатов", `${chairShort}  ${date} г.`];
  approve.forEach((t) => add({ ind: IND_APPROVE, b: true, runs: [{ t, b: true }] }));
  add({});
  add({ jc: "right" });
  const no = displayNumber(input.number);
  const title =
    input.title ??
    (input.supplementary ? (kk ? `ҚОСЫМША ҚОРЫТЫНДЫ  № ${no}` : `ДОПОЛНИТЕЛЬНОЕ ЗАКЛЮЧЕНИЕ  № ${no}`) : kk ? `Қ О Р Ы Т Ы Н Д Ы  № ${no}` : `З А К Л Ю Ч Е Н И Е  № ${no}`);
  add({ jc: "center", b: true, runs: [{ t: title, b: true }] });
  sub.forEach((t) => add({ jc: "center", b: true, runs: [{ t, b: true }] }));
  add({ jc: "center" });
  if (cityText) {
    const cp = cityText.split(/\s*\t+\s*|\s{2,}/).map((x) => x.trim()).filter(Boolean);
    add({ tabs: RIGHT_TAB, runs: [{ t: cp.length === 2 ? `${cp[0]}\t${cp[1]}` : cp.join(" ") }] });
    add({});
  }

  let lastEmpty = true;
  let count = 0;
  const srcText: string[] = [];
  for (let i = bodyStart; i <= bodyEnd; i++) {
    const s = segs[i];
    if (s.kind === "tbl") {
      out.push(s.xml!);
      srcText.push(s.text);
      lastEmpty = false;
      count++;
      continue;
    }
    if (s.img && !s.text.trim()) {
      issues.push("Изображение из проекта не перенесено (только текст)");
      continue;
    }
    const rr = norm(s.runs);
    if (!rr.length) continue;
    srcText.push(s.text);
    count++;
    const heading = (s.jc === "center" || /^(I|II|III|IV|V|VI|VII|VIII|IX|X)\.\s/.test(s.text.trim())) && s.bold;
    if (heading) {
      if (!lastEmpty) add({});
      add({ jc: "center", b: true, keep: true, runs: rr, pageBreakBefore: s.pageBreak });
    } else if (s.jc === "right") add({ jc: "right", runs: rr });
    else add({ ind: IND_BODY, jc: "both", runs: rr, keep: s.bold, pageBreakBefore: s.pageBreak });
    lastEmpty = false;
  }
  // Последний абзац текста держится вместе с подписью.
  for (let j = Math.max(0, out.length - 1); j < out.length; j++) if (!out[j].includes("<w:keepNext/>")) out[j] = out[j].replace("<w:pPr>", "<w:pPr><w:keepNext/>");
  add({ keep: true });
  signs.forEach((g, k) => {
    if (k > 0) add({ keep: true });
    add({ keep: true, ind: '<w:ind w:firstLine="708"/>', tabs: RIGHT_TAB, runs: [{ t: `${g.label}\t${g.name}` }] });
  });
  if (signIdx < 0) issues.push(signName ? "Подпись в проекте не найдена — поставлен исполнитель дела" : "В проекте не найдена подпись исполнителя («Член Комиссии …»)");
  if (input.qrPng) {
    out.push(
      `<w:p><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="40" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="1080000" cy="1080000"/><wp:docPr id="1" name="QR"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="qr-card.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdQr"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1080000" cy="1080000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
    );
  }

  // Сверка: весь основной текст исполнителя присутствует в новом документе в том же порядке.
  const flat = (s: string) => s.replace(/[\s \t]+/g, "");
  const newText = flat(
    out
      .join("")
      .replace(/<w:tab\/>/g, "")
      .match(/<w:t[^>]*>[^<]*<\/w:t>/g)!
      .map((x) => dec(x.replace(/<[^>]+>/g, "")))
      .join(""),
  );
  const want = flat(srcText.join(""));
  if (!newText.includes(want)) issues.push("Текст основной части не совпал после оформления по шаблону");

  const bytes = await packDocx(out.join(""), input, title);
  return { bytes, bodyParagraphs: count, detected: { title: titleIdx >= 0, city: !!cityText, signature: signIdx >= 0 }, sub, issues };
}

const NS =
  'xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:w10="urn:schemas-microsoft-com:office:word" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wne="http://schemas.microsoft.com/office/word/2006/wordml" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const FIXED = "2026-01-01T00:00:00Z";

async function packDocx(body: string, input: Tpl4Input, title: string): Promise<Uint8Array> {
  const lang = input.lang === "kk" ? "kk-KZ" : "ru-RU";
  const z = new JSZip();
  const d = new Date(FIXED);
  const put = (name: string, data: string | Uint8Array) => z.file(name, data, { date: d });
  put(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
  );
  put(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
  );
  put(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>${input.qrPng ? '<Relationship Id="rIdQr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/qr.png"/>' : ""}</Relationships>`,
  );
  put(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/><w:pgNumType w:start="1"/></w:sectPr></w:body></w:document>`,
  );
  put(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="28"/><w:szCs w:val="28"/><w:lang w:val="${lang}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`,
  );
  put("word/settings.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="708"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  // Номер страницы вверху по центру (как в шаблоне №4).
  put(
    "word/header1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>2</w:t></w:r><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p></w:hdr>`,
  );
  if (input.qrPng) put("word/media/qr.png", input.qrPng);
  put(
    "docProps/core.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title.replace(/ (?=\S )/g, "").replace(/\s+/g, " "))}</dc:title><dc:creator>КЗППА РКА платформа</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${FIXED}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${FIXED}</dcterms:modified></cp:coreProperties>`,
  );
  put("docProps/app.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>КЗППА РКА платформа</Application></Properties>`);
  return z.generateAsync({ type: "uint8array", compression: "DEFLATE", platform: "UNIX" });
}
