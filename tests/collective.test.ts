import { describe, expect, it } from "vitest";
import { AlignmentType, Document, Packer, Paragraph, TextRun } from "docx";
import JSZip from "jszip";
import { assignmentLetter } from "@/domain/templates";
import { inviteText } from "@/domain/vote-invite";
import { buildConclusionTpl4Docx } from "@/server/docs/conclusion-tpl4";

const base = { addressee: { firstName: "Олжас", patronymic: "Серикович" }, caseNumber: "012", applicant: "Иванов И.И.", rkaNumber: "04-01/1500", rkaDate: "01.12.2026", receivedAt: "02.12.2026", summary: "—", subject: "изучить материалы", deadline: "17.12.2026", workspaceLink: "https://kzppa-platform.vercel.app/w/x", replyTo: "kzppa.rka@gmail.com", chairFullName: "Тулегенов Артур Куанышевич", commissionName: "Комиссия по защите профессиональных прав адвокатов" };

describe("Коллективное поручение", () => {
  it("одно письмо всем: «Уважаемые коллеги!» и список исполнителей с ответственным", () => {
    const l = assignmentLetter("ru", { ...base, executors: ["Ахметов Олжас Серикович", "Петров Даурен Иванович", "Сидоров Серик Маратович"] });
    expect(l.text.startsWith("Уважаемые коллеги!")).toBe(true);
    expect(l.text).toContain("Вам совместно поручено");
    expect(l.text).toContain("Исполнители: Ахметов Олжас Серикович (ответственный), Петров Даурен Иванович, Сидоров Серик Маратович.");
    expect(l.subject).toBe("Поручение Комиссии РКА — обращение № 12");
    const one = assignmentLetter("ru", base);
    expect(one.text.startsWith("Уважаемый Олжас Серикович!")).toBe(true);
    expect(one.text).not.toContain("Исполнители:");
    const kk = assignmentLetter("kk", { ...base, executors: ["А", "Б"] });
    expect(kk.text.startsWith("Құрметті әріптестер!")).toBe(true);
    expect(kk.text).toContain("Орындаушылар: А (жауапты), Б.");
  });

  it("в приглашении к голосованию — «Исполнители — …»", () => {
    const t = inviteText({ lang: "ru", caseNo: "012", applicant: "Иванов И.И.", executor: "Ахметов О.С.", executors: ["Ахметов О.С.", "Петров Д.И."], round: 1, link: "https://x/p/a", start: null, until: null, hours: 24, orgName: "Комиссия", greetRu: "Уважаемый!", greetKk: "Құрметті!" });
    expect(t.text).toContain("Исполнители — Ахметов О.С., Петров Д.И.");
  });

  it("заключение по шаблону №4 сохраняет подписи всех исполнителей", async () => {
    const d = new Document({ sections: [{ children: [
      new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "ЗАКЛЮЧЕНИЕ", bold: true })] }),
      new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "по коллективному обращению адвокатов", bold: true })] }),
      new Paragraph({ children: [new TextRun("г. Астана\t2026 года")] }),
      new Paragraph({ children: [new TextRun("Комиссия рассмотрела коллективное обращение.")] }),
      new Paragraph({ children: [] }),
      new Paragraph({ children: [new TextRun("Член Комиссии\t\t\tАхметов О.С.")] }),
      new Paragraph({ children: [new TextRun("Член Комиссии\t\t\tПетров Д.И.")] }),
      new Paragraph({ children: [new TextRun("Член Комиссии\t\t\tСидоров С.М.")] }),
    ] }] });
    const r = await buildConclusionTpl4Docx({ source: new Uint8Array(await Packer.toBuffer(d)), lang: "ru", number: "012", approvedDate: "2026-12-20", chairFullName: "Тулегенов Артур Куанышевич", applicant: "Иванов И.И." });
    expect(r.issues).toEqual([]);
    const xml = await (await JSZip.loadAsync(r.bytes)).file("word/document.xml")!.async("string");
    for (const n of ["Ахметов О.С.", "Петров Д.И.", "Сидоров С.М."]) expect(xml).toContain(n);
    // без подписей в проекте — подписи всех исполнителей из поручения
    const d2 = new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun({ text: "ЗАКЛЮЧЕНИЕ", bold: true })], alignment: AlignmentType.CENTER }), new Paragraph({ children: [new TextRun("Текст.")] })] }] });
    const r2 = await buildConclusionTpl4Docx({ source: new Uint8Array(await Packer.toBuffer(d2)), lang: "ru", number: "012", approvedDate: "2026-12-20", chairFullName: "Тулегенов Артур Куанышевич", applicant: "Иванов И.И.", executorFullNames: ["Ахметов Олжас Серикович", "Петров Даурен Иванович"] });
    const x2 = await (await JSZip.loadAsync(r2.bytes)).file("word/document.xml")!.async("string");
    expect(x2).toContain("Ахметов О.С.");
    expect(x2).toContain("Петров Д.И.");
  }, 30_000);
});
