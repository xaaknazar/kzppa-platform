import { describe, expect, it } from "vitest";
import { effectiveTally, needsQuorumCorrection, quorumRequired, quorumRuleProblem, tally, type DecisionRule, type QuorumRule } from "@/domain/quorum";
import { hasCloudLinks, materialError, MATERIAL_MAX_BYTES, MATERIAL_PART_BYTES, materialMime, mediaKind, parseRange, partCount } from "@/domain/materials";

const half: QuorumRule = { kind: "more_than_half_of_composition" };
const old: QuorumRule = { kind: "min_participants", min: 16, composition: 30 };
const decisionRule: DecisionRule = { kind: "for_more_than_half_of_participants", source: "п. 20", chairCastingVote: true };
const ids = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`);
const run = (composition: number, votes: number, quorumRule: QuorumRule, recusedMemberIds: string[] = []) =>
  tally({ eligibleMemberIds: ids(composition), recusedMemberIds, votes: ids(votes).map((memberId) => ({ memberId, choice: "for" as const })), quorumRule, decisionRule });

describe("кворум при изменении состава", () => {
  it("формула даёт прежние 16 для 30 и 15 для 29", () => {
    expect(quorumRequired(half, 30)).toBe(16);
    expect(quorumRequired(half, 29)).toBe(15);
  });
  it("14 из 29 — кворума нет, 15 — есть", () => {
    expect(run(29, 14, half).outcome).toBe("no_quorum");
    expect(run(29, 15, half)).toMatchObject({ quorumReached: true, outcome: "accepted", quorumRequired: 15 });
  });
  it("порог 16/30 к составу 29 не применяется: итог не определён, нужно уточнение", () => {
    const t = run(29, 20, old);
    expect(t).toMatchObject({ quorumReached: false, outcome: "undetermined" });
    expect(quorumRuleProblem(old, 29)).toContain("состава 30");
    const c = { eligibleSnapshot: ids(29), quorumRule: old, tally: t };
    expect(needsQuorumCorrection(c)).toBe(true);
    const fixed = run(29, 20, half);
    expect(effectiveTally({ tally: t, tallyCorrection: { tally: fixed } })?.outcome).toBe("accepted");
    expect(needsQuorumCorrection({ ...c, tallyCorrection: { tally: fixed } })).toBe(false);
  });
  it("обычный итог уточнить нельзя", () => {
    for (const n of [10, 20]) expect(needsQuorumCorrection({ eligibleSnapshot: ids(29), quorumRule: half, tally: run(29, n, half) })).toBe(false);
  });
  it("отвод не снижает порог: он считается от состава", () => {
    expect(run(29, 14, half, ["m28"])).toMatchObject({ eligible: 28, quorumRequired: 15, quorumReached: false });
  });
});

describe("материалы дела", () => {
  it("принимает аудио и видео, отклоняет исполняемое, HTML и пустое", () => {
    expect(materialError("Запись.M4A", 10)).toBeNull();
    expect(materialError("заседание.mp4", MATERIAL_MAX_BYTES)).toBeNull();
    expect(materialError("заседание.mp4", MATERIAL_MAX_BYTES + 1)).toContain("300 МБ");
    for (const f of ["a.exe", "a.html", "a.svg", "без расширения"]) expect(materialError(f, 10)).toContain("не поддерживается");
    expect(materialError("a.pdf", 0)).toContain("пустой");
    expect(mediaKind("a.ogg")).toBe("audio");
    expect(materialMime("a.mov")).toBe("video/quicktime");
  });
  it("части и диапазоны", () => {
    expect(partCount(MATERIAL_PART_BYTES)).toBe(1);
    expect(partCount(MATERIAL_PART_BYTES + 1)).toBe(2);
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=10-500", 100)).toEqual({ start: 10, end: 99 });
    expect(parseRange("bytes=-5", 100)).toEqual({ start: 95, end: 99 });
    expect(parseRange("bytes=100-", 100)).toBe("bad");
  });
  it("видит облачные ссылки в письме", () => {
    expect(hasCloudLinks("том 1 https://cloud.mail.ru/stock/abc")).toBe(true);
    expect(hasCloudLinks("https://www.advokatura.kz/x")).toBe(false);
  });
});
