/** Материалы, которые председатель или секретарь прикладывает к существующему делу. Без зависимостей от сервера. */

export const MATERIAL_PART_BYTES = 4 * 1024 * 1024; // предел одного запроса на Vercel — 4,5 МБ
export const MATERIAL_MAX_BYTES = 300 * 1024 * 1024;

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  rtf: "application/rtf",
  odt: "application/vnd.oasis.opendocument.text",
  txt: "text/plain; charset=utf-8",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  heic: "image/heic",
  zip: "application/zip",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  amr: "audio/amr",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  "3gp": "video/3gpp",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
};

export const MATERIAL_ACCEPT = Object.keys(TYPES).map((e) => `.${e}`).join(",");

export const fileExt = (name: string) => (/\.([a-z0-9]+)$/i.exec(name.trim())?.[1] ?? "").toLowerCase();

/** Тип определяется расширением, а не тем, что прислал браузер: активное содержимое (HTML, SVG) не принимается. */
export const materialMime = (name: string): string | null => TYPES[fileExt(name)] ?? null;

export function mediaKind(name: string | null | undefined): "audio" | "video" | null {
  const m = materialMime(name ?? "");
  return m?.startsWith("audio/") ? "audio" : m?.startsWith("video/") ? "video" : null;
}

/** Открывается прямо в браузере, без скачивания. */
export const opensInline = (name: string | null | undefined) => {
  const e = fileExt(name ?? "");
  return e === "pdf" || ["jpg", "jpeg", "png"].includes(e) || mediaKind(name) !== null;
};

export function materialError(name: string, size: number): string | null {
  if (!materialMime(name)) return `Файл «${name}» не поддерживается. Подойдут PDF, Word, Excel, фото, аудио, видео и ZIP.`;
  if (!Number.isSafeInteger(size) || size <= 0) return `Файл «${name}» пустой.`;
  if (size > MATERIAL_MAX_BYTES) return `Файл «${name}» больше ${MATERIAL_MAX_BYTES / 1024 / 1024} МБ. Сожмите его или разделите на части.`;
  return null;
}

export const partCount = (size: number) => Math.ceil(size / MATERIAL_PART_BYTES);

/** Заголовок Range → границы включительно. null — отдать целиком, "bad" — диапазон вне файла. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "bad" {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? "bad" : { start, end };
}

/** Ссылки на облачные диски в тексте письма: такие файлы почта не прикладывает, их нужно загрузить вручную. */
export function hasCloudLinks(text: string | null | undefined) {
  return /https?:\/\/(?:[\w-]+\.)*(?:cloud\.mail\.ru|drive\.google\.com|disk\.yandex\.[a-z]+|yadi\.sk|dropbox\.com|wetransfer\.com|we\.tl|1drv\.ms|onedrive\.live\.com|mega\.nz)\//i.test(text ?? "");
}
