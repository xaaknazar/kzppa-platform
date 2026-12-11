/** Проверка файлов нового обращения без письма (вкладка «Поручения»). Без зависимостей от сервера. */

export const MANUAL_CASE_MAX_BYTES = 4 * 1024 * 1024; // общий предел запроса на Vercel — 4,5 МБ
const ALLOWED = /\.(pdf|docx?|rtf|odt|jpe?g|png|heic|txt)$/i;

export function validateManualFiles(files: { name: string; bytes: Uint8Array }[]): string | null {
  const total = files.reduce((a, f) => a + f.bytes.byteLength, 0);
  if (total > MANUAL_CASE_MAX_BYTES) return "Файлы вместе больше 4 МБ. Приложите основное письмо РКА, остальное можно добавить позже, переслав на почту комиссии.";
  const bad = files.find((f) => !ALLOWED.test(f.name));
  if (bad) return `Файл «${bad.name}» не поддерживается. Подойдут PDF, Word, RTF, ODT, фото (JPG, PNG) и TXT.`;
  if (files.some((f) => f.bytes.byteLength === 0)) return "Один из файлов пустой.";
  return null;
}

