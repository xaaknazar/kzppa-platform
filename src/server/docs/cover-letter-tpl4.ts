import "server-only";
import JSZip from "jszip";
import { MM, Typesetter, type Run } from "./conclusion-pdf";
import { shortName } from "./conclusion-tpl4";

/**
 * Сопроводительное письмо в РКА по образцу, утверждённому председателем (письма №2, №5, №6, №8, №9):
 * адресат справа, «Исх. № … от …», «О направлении заключения», текст с итогами голосования,
 * дополнительный абзац (если нужен), «Приложение: 1. Заключение № N … — на K л., в формате PDF»,
 * подпись председателя. PDF — для отправки в РКА, DOCX — для правки.
 */

export interface CoverTpl4Data {
  outgoingNumber: string; // КЗППА-2026/009
  outgoingDate: string; // 17.11.2026
  conclusionNumber: string; // 9
  conclusionDate: string; // 17.11.2026
  /** «коллегии адвокатов области Абай Жуаспаевой Гульнар Рымгалиевны» (RU) / «… Ж.С. Сапарханованың» (KK). */
  applicantGenitive: string;
  /** Для темы письма: «Жуаспаевой Г.Р.»; если не задано — выводится из applicantGenitive. */
  applicantShort?: string;
  rkaNumber: string;
  rkaDate: string;
  vote: { participated: number; composition: number; for: number; against: number; abstain: number };
  pages: number;
  extraParagraph?: string | null;
  addressee: string;
  chairFullName: string;
  supplementary?: boolean;
}

const KK_MONTH_LOC = ["қаңтардағы", "ақпандағы", "наурыздағы", "сәуірдегі", "мамырдағы", "маусымдағы", "шілдедегі", "тамыздағы", "қыркүйектегі", "қазандағы", "қарашадағы", "желтоқсандағы"];

/** «03.11.2026» → «2026 жылғы 3 қарашадағы». */
export function kkDateLoc(ddmmyyyy: string) {
  const m = ddmmyyyy.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!m) return ddmmyyyy;
  return `${m[3]} жылғы ${Number(m[1])} ${KK_MONTH_LOC[Number(m[2]) - 1]}`;
}

/** Последние три слова родительного падежа → «Жуаспаевой Г.Р.». */
function shortFromGenitive(g: string) {
  const w = g.trim().split(/\s+/);
  if (w.length < 3) return g.trim();
  const [f, i, o] = w.slice(-3);
  return `${f} ${i[0]}.${o[0]}.`;
}

export function coverLetterTpl4(lang: "ru" | "kk", d: CoverTpl4Data) {
  const v = d.vote;
  const n = d.conclusionNumber;
  if (lang === "kk") {
    const kd = kkDateLoc(d.conclusionDate);
    const kind = d.supplementary ? "қосымша қорытындысын" : "қорытындысын";
    return {
      addressee: d.addressee,
      number: `Шығ. № ${d.outgoingNumber}, ${d.outgoingDate}`,
      title: d.supplementary ? "Қосымша қорытындыны жолдау туралы" : "Қорытындыны жолдау туралы",
      body: `Республикалық адвокаттар алқасының Адвокаттардың кәсіби құқықтарын қорғау жөніндегі комиссиясының ${d.applicantGenitive} өтініші бойынша (РАА-ның ${kkDateLoc(d.rkaDate)} № ${d.rkaNumber} хаты) ${kd} № ${n} ${kind} қарауға жолдаймын. Қорытынды Комиссия мүшелерінің дауыс беру нәтижесі бойынша қабылданды: Комиссияның ${v.composition} мүшесінің ${v.participated}-ы дауыс беруге қатысты, оның ішінде «жақтап» — ${v.for}, «қарсы» — ${v.against}, «қалыс қалған» — ${v.abstain}.`,
      extra: d.extraParagraph?.trim() || null,
      attachHead: "Қосымша:",
      attach: `1. QR-коды бар ${kd} № ${n} қорытынды — ${d.pages} парақта, PDF форматында.`,
      sign: ["Адвокаттардың кәсіби құқықтарын", "қорғау жөніндегі комиссиясының төрағасы"],
      signName: shortName(d.chairFullName, "kk"),
      subject: `${d.outgoingNumber} — адвокат ${d.applicantShort ?? d.applicantGenitive} өтініші бойынша № ${n} қорытынды`,
      mail: `Құрметті әріптестер!\n\nАдвокаттардың кәсіби құқықтарын қорғау жөніндегі РАА комиссиясының ${d.applicantGenitive} өтініші бойынша (РАА-ның ${kkDateLoc(d.rkaDate)} № ${d.rkaNumber} хаты) ${kd} № ${n} ${kind} жолдаймын.\n\nҚосымшалар:\n1. ${d.outgoingDate} № ${d.outgoingNumber} ілеспе хат — PDF.\n2. QR-коды бар № ${n} қорытынды, ${d.pages} парақ — PDF.\n\nҚұрметпен,\n${kkFullName(d.chairFullName)}\nАдвокаттардың кәсіби құқықтарын қорғау жөніндегі РАА комиссиясының төрағасы`,
      coverFile: `Ілеспе хат № ${d.outgoingNumber.replace(/\//g, "-")}`,
    };
  }
  const kind = d.supplementary ? "дополнительное заключение" : "заключение";
  return {
    addressee: d.addressee,
    number: `Исх. № ${d.outgoingNumber} от ${d.outgoingDate}`,
    title: d.supplementary ? "О направлении дополнительного заключения" : "О направлении заключения",
    body: `Направляю для рассмотрения ${kind} Комиссии Республиканской коллегии адвокатов по защите профессиональных прав адвокатов № ${n} от ${d.conclusionDate} по обращению адвоката ${d.applicantGenitive} (письмо РКА № ${d.rkaNumber} от ${d.rkaDate}). Заключение принято Комиссией по результатам голосования: участвовали ${v.participated} из ${v.composition} членов Комиссии, «за» — ${v.for}, «против» — ${v.against}, воздержались — ${v.abstain}.`,
    extra: d.extraParagraph?.trim() || null,
    attachHead: "Приложение:",
    attach: `1. ${d.supplementary ? "Дополнительное заключение" : "Заключение"} № ${n} от ${d.conclusionDate} с QR-кодом — на ${d.pages} л., в формате PDF.`,
    sign: ["Председатель Комиссии по защите", "профессиональных прав адвокатов"],
    signName: shortName(d.chairFullName, "kk"),
    subject: `${d.outgoingNumber} — ${kind} № ${n} по обращению адвоката ${d.applicantShort ?? shortFromGenitive(d.applicantGenitive)}`,
    mail: `Уважаемые коллеги!\n\nНаправляю ${kind} Комиссии РКА по защите профессиональных прав адвокатов № ${n} от ${d.conclusionDate} по обращению адвоката ${d.applicantGenitive} (письмо РКА № ${d.rkaNumber} от ${d.rkaDate}).\n\nПриложения:\n1. Сопроводительное письмо № ${d.outgoingNumber} от ${d.outgoingDate} — PDF.\n2. ${d.supplementary ? "Дополнительное заключение" : "Заключение"} № ${n} с QR-кодом на ${d.pages} л. — PDF.\n\nС уважением,\n${ruFirstLast(d.chairFullName)}\nПредседатель Комиссии РКА по защите профессиональных прав адвокатов`,
    coverFile: `Сопроводительное письмо № ${d.outgoingNumber.replace(/\//g, "-")}`,
  };
}

/** «Тулегенов Артур Куанышевич» → «Артур Куанышевич Тулегенов» (как в подписи писем председателя). */
function ruFirstLast(full: string) {
  const p = full.trim().split(/\s+/);
  return p.length >= 2 ? `${p.slice(1).join(" ")} ${p[0]}` : full;
}
function kkFullName(full: string) {
  const p = full.trim().split(/\s+/);
  if (p.length < 3) return ruFirstLast(full);
  // Отчество по-казахски: «Куанышевич» → «Қуанышұлы» — только если указано в составе; иначе как есть.
  return `${p[1]} ${p[2]} ${p[0]}`;
}

/* ── DOCX ── */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const run = (t: string, o: { b?: boolean; sz?: number } = {}) =>
  `<w:r><w:rPr>${o.b ? '<w:b w:val="1"/><w:bCs w:val="1"/>' : ""}<w:sz w:val="${o.sz ?? 28}"/><w:szCs w:val="${o.sz ?? 28}"/></w:rPr>${t
    .split(/(\t|\n)/)
    .map((x) => (x === "\t" ? "<w:tab/>" : x === "\n" ? "<w:br/>" : x ? `<w:t xml:space="preserve">${esc(x)}</w:t>` : ""))
    .join("")}</w:r>`;
const para = (inner: string, ppr = "") => `<w:p><w:pPr>${ppr}<w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${inner}</w:p>`;

export async function buildCoverLetterTpl4Docx(lang: "ru" | "kk", d: CoverTpl4Data): Promise<Uint8Array> {
  const c = coverLetterTpl4(lang, d);
  const RT = '<w:tabs><w:tab w:val="right" w:pos="9355"/></w:tabs>';
  const body = [
    para(run(c.addressee), '<w:ind w:left="4320"/>'),
    para(run(c.number, { sz: 20 })),
    para(""),
    para(run(c.title, { b: true })),
    para(""),
    para(run(c.body), '<w:ind w:firstLine="720"/><w:jc w:val="both"/>'),
    ...(c.extra ? [para(run(c.extra), '<w:ind w:firstLine="720"/><w:jc w:val="both"/>')] : []),
    para(run(`${c.attachHead}\n${c.attach}`)),
    para(""),
    para(""),
    para(run(c.sign[0])),
    para(run(`${c.sign[1]}\t${c.signName}`), RT),
  ].join("");
  const z = new JSZip();
  const date = new Date("2026-01-01T00:00:00Z");
  const put = (n: string, s: string) => z.file(n, s, { date });
  put("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`);
  put("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  put("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  put("word/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="28"/><w:szCs w:val="28"/><w:lang w:val="${lang === "kk" ? "kk-KZ" : "ru-RU"}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`);
  put("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return z.generateAsync({ type: "uint8array", compression: "DEFLATE", platform: "UNIX" });
}

/* ── PDF ── */

export async function buildCoverLetterPdf(lang: "ru" | "kk", d: CoverTpl4Data, opts: { fixedDate?: Date | null } = {}): Promise<{ bytes: Uint8Array; pages: number }> {
  const c = coverLetterTpl4(lang, d);
  const ts = await Typesetter.create({ lang, title: c.coverFile, margins: { top: 20 * MM, right: 15 * MM, bottom: 20 * MM, left: 30 * MM }, baseSize: 14, lineHeight: 1.15, fixedDate: opts.fixedDate ?? null, font: "times" });
  const r = (text: string, o: Partial<Run> = {}): Run[] => [{ text, ...o }];
  ts.paragraph(r(c.addressee), { indentLeft: 76.2 * MM });
  ts.paragraph(r(c.number, { size: 10 }), { size: 10 });
  ts.blank();
  ts.paragraph(r(c.title, { bold: true }), { bold: true });
  ts.blank();
  ts.paragraph(r(c.body), { align: "justify", firstLine: 12.7 * MM });
  if (c.extra) ts.paragraph(r(c.extra), { align: "justify", firstLine: 12.7 * MM });
  ts.paragraph(r(c.attachHead));
  ts.paragraph(r(c.attach), { align: "justify" });
  ts.blank();
  ts.blank();
  ts.paragraph(r(c.sign[0]));
  ts.splitLine(r(c.sign[1]), r(c.signName));
  const bytes = await ts.save();
  return { bytes, pages: ts.pages.length };
}
