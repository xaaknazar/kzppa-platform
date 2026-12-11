import { describe, expect, it } from "vitest";
import { MANUAL_CASE_MAX_BYTES, validateManualFiles } from "@/domain/manual-case";

const f = (name: string, size: number) => ({ name, bytes: new Uint8Array(size) });

describe("новое обращение без письма: проверка файлов", () => {
  it("принимает письмо РКА в PDF и фото", () => {
    expect(validateManualFiles([f("Письмо РКА.pdf", 1000), f("скан.JPG", 2000)])).toBeNull();
  });
  it("отклоняет файлы больше 4 МБ вместе", () => {
    expect(validateManualFiles([f("a.pdf", MANUAL_CASE_MAX_BYTES), f("b.pdf", 1)])).toMatch(/4 МБ/);
  });
  it("отклоняет неподдерживаемый формат и пустой файл", () => {
    expect(validateManualFiles([f("архив.zip", 10)])).toMatch(/не поддерживается/);
    expect(validateManualFiles([f("a.pdf", 0)])).toMatch(/пустой/);
  });
});
