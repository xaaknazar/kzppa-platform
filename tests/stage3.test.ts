import { describe, expect, it } from "vitest";
import { AlignmentType, Document, LevelFormat, Packer, Paragraph, TabStopType, TextRun } from "docx";
import JSZip from "jszip";
import { buildConclusionTpl4Docx, dateWords, displayNumber, shortName } from "@/server/docs/conclusion-tpl4";
import { buildFinalConclusionPdf } from "@/server/docs/conclusion-pdf";
import { buildCoverLetterPdf, buildCoverLetterTpl4Docx, coverLetterTpl4 } from "@/server/docs/cover-letter-tpl4";
import { qrPngBytes } from "@/server/docs/qr";
import { inviteText } from "@/domain/vote-invite";
import { bootstrapEntries } from "@/domain/bootstrap";
import { sha256Hex } from "@/domain/hash";
import { VOTE_TOKEN_RE } from "@/server/vote-token-re";
import { parseRoster } from "@/domain/roster-import";

const LONG =
  "Комиссия изучила материалы обращения и установила, что действия должностных лиц органа досудебного расследования препятствовали адвокату в осуществлении профессиональной деятельности, в том числе в ознакомлении с материалами дела и в свидании с подзащитным наедине и конфиденциально.";

export async function executorDraft(): Promise<Uint8Array> {
  const d = new Document({
    numbering: { config: [{ reference: "n1", levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1)", alignment: AlignmentType.LEFT }] }] },
    sections: [
      {
        children: [
          new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: "«Утверждаю»", bold: true })] }),
          new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: "Председатель Комиссии ____________", bold: true })] }),
          new Paragraph({ children: [] }),
          new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "ЗАКЛЮЧЕНИЕ", bold: true })] }),
          new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "по обращению адвоката коллегии адвокатов области Абай", bold: true })] }),
          new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "Жуаспаевой Гульнар Рымгалиевны", bold: true })] }),
          new Paragraph({ children: [] }),
          new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: 9355 }], children: [new TextRun("г. Астана\t«___» ________ 2026 года")] }),
          new Paragraph({ children: [] }),
          new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "I. Обстоятельства", bold: true })] }),
          ...Array.from({ length: 6 }, (_, i) => new Paragraph({ alignment: AlignmentType.JUSTIFIED, indent: { firstLine: 709 }, children: [new TextRun(`${LONG} Абзац ${i + 1}.`)] })),
          new Paragraph({ numbering: { reference: "n1", level: 0 }, children: [new TextRun("признать нарушенными профессиональные права адвоката;")] }),
          new Paragraph({ numbering: { reference: "n1", level: 0 }, children: [new TextRun("направить заключение в РКА.")] }),
          new Paragraph({ children: [] }),
          new Paragraph({ children: [new TextRun("Член Комиссии\t\t\t\t\tХабиев Д.Т.")] }),
          new Paragraph({ children: [] }),
        ],
      },
    ],
  });
  const b = await Packer.toBuffer(d);
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

describe("Этап 3: заключение по шаблону №4", () => {
  it("даты, ФИО и номер как в практике", () => {
    expect(dateWords("2026-11-17", "ru")).toBe("17 ноября 2026");
    expect(dateWords("2026-11-03", "kk")).toBe("2026 жылғы 3 қараша");
    expect(shortName("Тулегенов Артур Куанышевич", "ru")).toBe("Тулегенов А.К.");
    expect(shortName("Тулегенов Артур Куанышевич", "kk")).toBe("А.К. Тулегенов");
    expect(displayNumber("009")).toBe("9");
    expect(displayNumber("009/01")).toBe("9/01");
  });

  it("переоформляет проект исполнителя: утверждение, заголовок № N, город/дата, подпись, QR; текст не теряется", async () => {
    const qr = await qrPngBytes("https://kzppa-platform.vercel.app/v/x", 300);
    const r = await buildConclusionTpl4Docx({ source: await executorDraft(), lang: "ru", number: "009", approvedDate: "2026-11-17", chairFullName: "Тулегенов Артур Куанышевич", applicant: "Жуаспаева Г.Р.", qrPng: qr });
    expect(r.issues).toEqual([]);
    expect(r.detected).toEqual({ title: true, city: true, signature: true });
    const z = await JSZip.loadAsync(r.bytes);
    const xml = await z.file("word/document.xml")!.async("string");
    const text = (xml.match(/<w:t[^>]*>[^<]*<\/w:t>/g) ?? []).map((x) => x.replace(/<[^>]+>/g, "")).join("|");
    expect(text).toContain("Утверждаю");
    expect(text).toContain("Тулегенов А.К.  17 ноября 2026 г.");
    expect(text).toContain("З А К Л Ю Ч Е Н И Е  № 9");
    expect(text).toContain("Жуаспаевой Гульнар Рымгалиевны");
    expect(text).toContain("1) признать нарушенными");
    expect(text).toContain("Хабиев Д.Т.");
    expect(text).not.toContain("____________");
    expect(xml).toContain('r:embed="rIdQr"');
    expect(z.file("word/media/qr.png")).toBeTruthy();
    // PDF по тому же DOCX (без QR в DOCX — QR ставит PDF)
    const plain = await buildConclusionTpl4Docx({ source: await executorDraft(), lang: "ru", number: "009", approvedDate: "2026-11-17", chairFullName: "Тулегенов Артур Куанышевич", applicant: "Жуаспаева Г.Р." });
    const pdf = await buildFinalConclusionPdf({ source: { bytes: plain.bytes, format: "docx", filename: "Заключение № 9.docx" }, qrUrl: "https://kzppa-platform.vercel.app/v/abc#h", lang: "ru", template: "tpl4", fixedDate: "2026-11-17" });
    expect(pdf.textCheck.issues).toEqual([]);
    expect(pdf.pages).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("казахское заключение: БЕКІТЕМІН, Қ О Р Ы Т Ы Н Д Ы", async () => {
    const d = new Document({ sections: [{ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "ҚОРЫТЫНДЫ", bold: true })] }), new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "Ж.С. Сапарханованың өтініші бойынша", bold: true })] }), new Paragraph({ children: [new TextRun("Астана қаласы\t2026 жылғы 3 қараша")] }), new Paragraph({ children: [new TextRun("Комиссия өтінішті қарады.")] }), new Paragraph({ children: [new TextRun("Комиссия мүшесі\t\tА.К. Тортаев")] })] }] });
    const b = await Packer.toBuffer(d);
    const r = await buildConclusionTpl4Docx({ source: new Uint8Array(b), lang: "kk", number: "006", approvedDate: "2026-11-03", chairFullName: "Тулегенов Артур Куанышевич", applicant: "Сапарханова Ж.С." });
    const xml = await (await JSZip.loadAsync(r.bytes)).file("word/document.xml")!.async("string");
    expect(xml).toContain("БЕКІТЕМІН");
    expect(xml).toContain("Қ О Р Ы Т Ы Н Д Ы  № 6");
    expect(xml).toContain("2026 жылғы 3 қараша");
    expect(xml).toContain("А.К. Тортаев");
    expect(r.issues).toEqual([]);
  });
});

describe("Этап 3: сопроводительное письмо", () => {
  const data = {
    outgoingNumber: "КЗППА-2026/009",
    outgoingDate: "17.11.2026",
    conclusionNumber: "9",
    conclusionDate: "17.11.2026",
    applicantGenitive: "коллегии адвокатов области Абай Жуаспаевой Гульнар Рымгалиевны",
    rkaNumber: "04-01/1462",
    rkaDate: "09.11.2026",
    vote: { participated: 27, composition: 30, for: 26, against: 0, abstain: 1 },
    pages: 5,
    extraParagraph: "Дополнительно сообщаем, что запрос от 1 ноября 2026 года рассмотрен.",
    addressee: "Председателю Республиканской коллегии адвокатов М. Ж. Мырзагараеву",
    chairFullName: "Тулегенов Артур Куанышевич",
  };
  it("текст как в практике: итоги голосования, число листов, свой абзац", () => {
    const t = coverLetterTpl4("ru", data);
    expect(t.body).toContain("участвовали 27 из 30 членов Комиссии, «за» — 26, «против» — 0, воздержались — 1.");
    expect(t.attach).toContain("на 5 л., в формате PDF");
    expect(t.extra).toBe(data.extraParagraph);
    expect(t.subject).toBe("КЗППА-2026/009 — заключение № 9 по обращению адвоката Жуаспаевой Г.Р.");
    expect(t.mail).toContain("2. Заключение № 9 с QR-кодом на 5 л. — PDF.");
    const k = coverLetterTpl4("kk", { ...data, applicantGenitive: "Ж.С. Сапарханованың" });
    expect(k.title).toBe("Қорытындыны жолдау туралы");
    expect(k.body).toContain("«жақтап» — 26");
    expect(k.body).toContain("кәсіби");
  });
  it("PDF и DOCX письма собираются", async () => {
    const pdf = await buildCoverLetterPdf("ru", data);
    expect(pdf.pages).toBe(1);
    const docx = await buildCoverLetterTpl4Docx("ru", data);
    const xml = await (await JSZip.loadAsync(docx)).file("word/document.xml")!.async("string");
    expect(xml).toContain("О направлении заключения");
    expect(xml).toContain("Дополнительно сообщаем");
  }, 30_000);
});

describe("Этап 2: голосование по ссылке", () => {
  it("приглашение как в практике (RU/KK), без входа", () => {
    const base = { caseNo: "010", applicant: "Иванова И.И.", executor: "Хабиев Даурен Тлеуович", round: 1, link: "https://kzppa-platform.vercel.app/p/" + "a".repeat(40), start: new Date("2026-11-26T11:00:00Z"), until: new Date("2026-11-27T11:00:00Z"), hours: 24, orgName: "Комиссия РКА по защите профессиональных прав адвокатов", greetRu: "Уважаемый Артур Куанышевич!", greetKk: "Құрметті Артур!" };
    const ru = inviteText({ ...base, lang: "ru" });
    expect(ru.subject).toBe("Комиссия РКА — голосование по обращению № 10 (Иванова И.И.)");
    expect(ru.text).toContain("Исполнитель — Хабиев Даурен Тлеуович.");
    expect(ru.text).toContain("Начало голосования: 26 ноября 2026 года, 16:00 (UTC+5).");
    expect(ru.text).toContain("Окончание голосования: 27 ноября 2026 года, 16:00 (UTC+5).");
    expect(ru.text).not.toMatch(/войдите/i);
    const kk = inviteText({ ...base, lang: "kk" });
    expect(kk.subject).toContain("дауыс беру");
    expect(kk.text).toContain("Жақтаймын");
    const test = inviteText({ ...base, lang: "ru", start: null, until: null });
    expect(test.text).toContain("Срок голосования — 24 ч с момента рассылки");
    expect(VOTE_TOKEN_RE.test("a".repeat(40))).toBe(true);
    expect(VOTE_TOKEN_RE.test("../" + "a".repeat(37))).toBe(false);
  });
  it("первичный доступ председателя: в политике только хеш адреса", async () => {
    const h = await sha256Hex("chair@example.kz");
    const e = bootstrapEntries({ bootstrapUsers: [{ emailSha256: h, fullName: "Тулегенов Артур Куанышевич", roles: ["chair", "member"] }, { emailSha256: "bad", fullName: "x", roles: [] }] });
    expect(e).toHaveLength(1);
    expect(e[0].roles).toEqual(["chair", "member"]);
    expect(bootstrapEntries({})).toEqual([]);
  });
});

describe("Импорт состава из листа «Состав Комиссии»", () => {
  it("понимает столбцы «Участвует в автоматическом распределении» и «Право голоса»", () => {
    const rows = parseRoster("ФИО\tКоллегия\tСтатус\tЭлектронная почта\tУчаствует в автоматическом распределении\tПраво голоса\nТулегенов Артур Куанышевич\tМангистауская ОКА\tПредседатель\tchair@example.kz\tНет\tДа\nИванов Иван Иванович\tВКО ОКА\tЧлен\tivanov@example.kz\tДа\tДа");
    expect(rows[0]).toMatchObject({ fullName: "Тулегенов Артур Куанышевич", collegium: "Мангистауская ОКА", inRotation: false, votingRight: true, roles: ["member", "chair"] });
    expect(rows[1]).toMatchObject({ inRotation: true, votingRight: true, roles: ["member"] });
    expect(rows.every((r) => !r.errors.length)).toBe(true);
  });
});
