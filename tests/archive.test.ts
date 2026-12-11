import { describe, expect, it } from "vitest";
import { archiveTally, matchMember, nameKey, normalizeChoice, parseArchiveFile } from "@/domain/archive";
import { can, type Principal } from "@/domain/acl";

const users = [
  { id: "u1", fullName: "Тулегенов Артур Куанышевич", email: "chair@example.kz" },
  { id: "u2", fullName: "Рамазанова Лейла Адильхановна", email: "leyla@example.kz" },
  { id: "u3", fullName: "Иванов Иван Иванович", email: "i1@example.kz" },
  { id: "u4", fullName: "Иванов Игорь Ильич", email: "i2@example.kz" },
];

describe("Архив: варианты голоса", () => {
  it("русские слова и пустое значение приводятся к коду", () => {
    expect(normalizeChoice("За")).toBe("for");
    expect(normalizeChoice(" ПРОТИВ ")).toBe("against");
    expect(normalizeChoice("Воздержалась")).toBe("abstain");
    expect(normalizeChoice("")).toBe("none");
    expect(normalizeChoice(null)).toBe("none");
    expect(normalizeChoice("может быть")).toBeNull();
  });
  it("итог считает только поданные голоса", () => {
    const t = archiveTally([{ choice: "for" }, { choice: "for" }, { choice: "against" }, { choice: "none" }]);
    expect(t).toEqual({ for: 2, against: 1, abstain: 0, none: 1, invited: 4, voted: 3 });
  });
});

describe("Архив: сопоставление с участниками платформы", () => {
  it("по адресу, по полному ФИО, по фамилии с инициалами", () => {
    expect(matchMember("кто угодно", "LEYLA@example.kz", users)).toEqual({ userId: "u2", how: "email" });
    expect(matchMember("тулегенов артур куанышевич", null, users)).toEqual({ userId: "u1", how: "name" });
    expect(matchMember("Тулегенов А.К.", null, users)).toEqual({ userId: "u1", how: "initials" });
    expect(nameKey("Тулегенов А.К.")).toBe(nameKey("Тулегенов Артур Куанышевич"));
  });
  it("двое с одинаковыми инициалами — не угадываем", () => {
    expect(matchMember("Иванов И. И.", null, users)).toEqual({ userId: null, how: "ambiguous" });
  });
  it("неизвестный человек и одна фамилия — нет совпадения", () => {
    expect(matchMember("Петров Пётр Петрович", null, users).how).toBe("none");
    expect(matchMember("Тулегенов", null, users).how).toBe("none");
  });
});

describe("Архив: проверка файла переноса", () => {
  const ok = {
    year: 2026,
    cases: [
      {
        number: 4,
        applicant: "Заявитель",
        rkaDate: "2026-10-01",
        rounds: [{ no: 1, startedAt: "2026-10-23 16:00", endsAt: "2026-10-24 16:00", votes: [{ member: "Иванов Иван Иванович", choice: "За" }] }],
        events: [{ at: "2026-10-23 16:00", title: "Начато голосование" }],
        files: [{ path: "004/conclusion.pdf", kind: "conclusion" }],
      },
    ],
  };
  it("правильный файл проходит, время без пояса — по Алматы", () => {
    const r = parseArchiveFile(ok);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.data?.cases[0].rounds[0].startedAt).toBe("2026-10-23T11:00:00.000Z");
  });
  it("ошибки: повтор номера, неизвестный голос, путь вне папки, неверная дата", () => {
    const bad = {
      year: 2026,
      cases: [
        { ...ok.cases[0], rkaDate: "01.10.2026", files: [{ path: "../secret.pdf" }] },
        { ...ok.cases[0], rounds: [{ no: 1, votes: [{ member: "Иванов Иван Иванович", choice: "может быть" }] }] },
      ],
    };
    const r = parseArchiveFile(bad);
    expect(r.ok).toBe(false);
    const all = r.errors.join("\n");
    expect(all).toMatch(/номер повторяется/);
    expect(all).toMatch(/неизвестный вариант/);
    expect(all).toMatch(/относительным/);
    expect(all).toMatch(/ГГГГ-ММ-ДД/);
  });
});

describe("Архив: права", () => {
  const p = (orgRoles: Principal["orgRoles"]): Principal => ({ userId: "x", orgRoles, caseRoles: [] });
  it("подробности — только председатель", () => {
    expect(can(p(["chair"]), "archive.read_full")).toBe(true);
    expect(can(p(["secretary"]), "archive.read_full")).toBe(false);
    expect(can(p(["member"]), "archive.read_full")).toBe(false);
    expect(can(p(["tech_admin"]), "archive.read_full")).toBe(false);
  });
  it("своё участие — председатель, секретарь и члены Комиссии", () => {
    expect(can(p(["member"]), "archive.read_own")).toBe(true);
    expect(can(p(["secretary"]), "archive.read_own")).toBe(true);
    expect(can(p(["chair"]), "archive.read_own")).toBe(true);
    expect(can(p(["auditor"]), "archive.read_own")).toBe(false);
    expect(can(p(["tech_admin"]), "archive.read_own")).toBe(false);
  });
});
