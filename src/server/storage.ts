import "server-only";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { db, schema, type Tx } from "@/db/client";
import { sha256Hex } from "@/domain/hash";
import { parseRange } from "@/domain/materials";
import { env } from "./env";

/**
 * STORE-01..05, MAIL-07. Неизменяемое хранилище объектов.
 * Физическое имя объекта — хеш, без персональных данных (STORE-04).
 * putImmutable: проверка размера и SHA-256, запись, перечитывание и сверка хеша.
 * Только после этого объект получает verified_at. Удаления нет (STORE-07, триггер в БД).
 */

interface Backend {
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  exists(key: string): Promise<boolean>;
}

const localRoot = path.join(process.cwd(), ".data", "objects");

const localBackend: Backend = {
  async put(key, bytes) {
    const p = path.join(localRoot, key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    try {
      await fs.access(p);
      return; // объект с этим хешем уже есть — не перезаписываем
    } catch {}
    await fs.writeFile(p, bytes, { flag: "wx" });
  },
  async get(key) {
    return new Uint8Array(await fs.readFile(path.join(localRoot, key)));
  },
  async exists(key) {
    try {
      await fs.access(path.join(localRoot, key));
      return true;
    } catch {
      return false;
    }
  },
};

const supabaseBackend: Backend = {
  async put(key, bytes, mime) {
    const r = await fetch(`${env.supabaseUrl}/storage/v1/object/${env.storageBucket}/${key}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.supabaseServiceKey}`,
        apikey: env.supabaseServiceKey,
        "content-type": mime || "application/octet-stream",
        "x-upsert": "false", // объекты неизменяемы
      },
      body: bytes as BodyInit,
    });
    if (!r.ok && r.status !== 409 && !(r.status === 400 && (await r.text()).includes("Duplicate"))) {
      throw new Error(`Хранилище отклонило запись объекта (HTTP ${r.status})`);
    }
  },
  async get(key) {
    const r = await fetch(`${env.supabaseUrl}/storage/v1/object/authenticated/${env.storageBucket}/${key}`, {
      headers: { authorization: `Bearer ${env.supabaseServiceKey}`, apikey: env.supabaseServiceKey },
    });
    if (!r.ok) throw new Error(`Объект недоступен в хранилище (HTTP ${r.status})`);
    return new Uint8Array(await r.arrayBuffer());
  },
  async exists(key) {
    const r = await fetch(`${env.supabaseUrl}/storage/v1/object/info/authenticated/${env.storageBucket}/${key}`, {
      headers: { authorization: `Bearer ${env.supabaseServiceKey}`, apikey: env.supabaseServiceKey },
    });
    return r.ok;
  },
};

function backend(): Backend {
  return env.supabaseServiceKey && env.supabaseUrl ? supabaseBackend : localBackend;
}

export function storageKey(orgId: string, sha: string) {
  return `${orgId}/${sha.slice(0, 2)}/${sha}`;
}

export interface StoredBlob {
  id: string;
  sha256: string;
  size: number;
  mimeType: string | null;
}

/** Сохранить байты как неизменяемый объект; повтор с теми же байтами возвращает тот же объект. */
export async function putImmutable(
  orgId: string,
  bytes: Uint8Array,
  mimeType: string,
  expected?: { sha256?: string; size?: number },
  tx?: Tx,
): Promise<StoredBlob> {
  const sha = await sha256Hex(bytes);
  if (expected?.size !== undefined && expected.size !== bytes.byteLength) {
    throw new Error(`Размер не совпал: ожидалось ${expected.size}, получено ${bytes.byteLength}`);
  }
  if (expected?.sha256 && expected.sha256 !== sha) throw new Error("SHA-256 не совпал с ожидаемым");

  const q = tx ?? db;
  const existing = await q.query.blobs.findFirst({
    where: and(eq(schema.blobs.organizationId, orgId), eq(schema.blobs.sha256, sha)),
  });
  if (existing?.verifiedAt) return { id: existing.id, sha256: sha, size: existing.size, mimeType: existing.mimeType };

  const key = storageKey(orgId, sha);
  const b = backend();
  await b.put(key, bytes, mimeType);
  // Перечитать и сверить хеш (MAIL-07): только после этого «сохранено и проверено».
  const back = await b.get(key);
  const backSha = await sha256Hex(back);
  if (backSha !== sha) throw new Error("Перечитанный объект не совпал по SHA-256");

  const [row] = await q
    .insert(schema.blobs)
    .values({ organizationId: orgId, sha256: sha, size: bytes.byteLength, mimeType, storageKey: key, verifiedAt: new Date() })
    .onConflictDoUpdate({ target: [schema.blobs.organizationId, schema.blobs.sha256], set: { verifiedAt: new Date() } })
    .returning();
  return { id: row.id, sha256: sha, size: row.size, mimeType: row.mimeType };
}

async function blobBytes(row: { storageKey: string; parts: number | null }): Promise<Uint8Array> {
  if (!row.parts) return backend().get(row.storageKey);
  const all: Uint8Array[] = [];
  for (let n = 0; n < row.parts; n++) all.push(await backend().get(`${row.storageKey}/${n}`));
  return new Uint8Array(Buffer.concat(all));
}

/** tx — если вызывается внутри транзакции: чтение через то же соединение (иначе взаимоблокировка пула). */
export async function readBlob(blobId: string, tx?: Tx): Promise<{ bytes: Uint8Array; mimeType: string | null; sha256: string }> {
  const row = await (tx ?? db).query.blobs.findFirst({ where: eq(schema.blobs.id, blobId) });
  if (!row) throw new Error("Объект не найден");
  const bytes = await blobBytes(row);
  return { bytes, mimeType: row.mimeType, sha256: row.sha256 };
}

/** STORE-08: проверка наличия и хеша. */
export async function verifyBlob(blobId: string): Promise<"ok" | "missing" | "modified"> {
  const row = await db.query.blobs.findFirst({ where: eq(schema.blobs.id, blobId) });
  if (!row) return "missing";
  try {
    const bytes = await blobBytes(row);
    return (await sha256Hex(bytes)) === row.sha256 ? "ok" : "modified";
  } catch {
    return "missing";
  }
}

/* ───────── Большие файлы: хранение и выдача частями ───────── */

export const partKey = (prefix: string, n: number) => `${prefix}/${n}`;

export async function putPart(prefix: string, n: number, bytes: Uint8Array): Promise<void> {
  await backend().put(partKey(prefix, n), bytes, "application/octet-stream");
}

/** Собрать загруженные части в один неизменяемый объект: перечитать, сверить размер, посчитать SHA-256. */
export async function finishParts(orgId: string, prefix: string, parts: number, partSize: number, size: number, mimeType: string): Promise<StoredBlob> {
  const h = createHash("sha256");
  let total = 0;
  for (let n = 0; n < parts; n++) {
    const b = await backend().get(partKey(prefix, n));
    if (b.byteLength !== Math.min(partSize, size - n * partSize)) throw new Error(`Часть ${n + 1} загружена не полностью`);
    h.update(b);
    total += b.byteLength;
  }
  if (total !== size) throw new Error("Размер файла не совпал с заявленным");
  const sha = h.digest("hex");
  const where = and(eq(schema.blobs.organizationId, orgId), eq(schema.blobs.sha256, sha));
  await db.insert(schema.blobs).values({ organizationId: orgId, sha256: sha, size, mimeType, storageKey: prefix, parts, partSize, verifiedAt: new Date() }).onConflictDoNothing();
  const row = (await db.query.blobs.findFirst({ where }))!;
  return { id: row.id, sha256: sha, size: row.size, mimeType: row.mimeType };
}

/**
 * Ответ с файлом. Всегда потоком: обычный ответ функции Vercel ограничен 4,5 МБ.
 * Range нужен браузеру для перемотки аудио и видео.
 */
export async function fileResponse(req: Request, blobId: string, sha256: string | null, filename: string, extra: Record<string, string> = {}): Promise<Response> {
  const row = await db.query.blobs.findFirst({ where: eq(schema.blobs.id, blobId) });
  if (!row) return new Response("Не найдено", { status: 404 });
  const broken = () => new Response("Целостность файла нарушена: хеш не совпал. Обратитесь к администратору.", { status: 409 });
  if (row.sha256 !== sha256) return broken();
  let whole: Uint8Array | null = null;
  if (!row.parts) {
    whole = await backend().get(row.storageKey);
    if ((await sha256Hex(whole)) !== row.sha256) return broken();
  }
  const size = whole ? whole.byteLength : row.size;
  const inline = new URL(req.url).searchParams.get("inline") === "1";
  const headers: Record<string, string> = {
    "content-type": row.mimeType ?? "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    ...extra,
  };
  const r = parseRange(req.headers.get("range"), size);
  if (r === "bad") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  const start = r?.start ?? 0;
  const end = r?.end ?? size - 1;
  const step = row.parts ? row.partSize! : 1024 * 1024;
  let pos = start;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (pos > end) return c.close();
      const n = Math.floor(pos / step);
      const base = n * step;
      const chunk = whole ? whole.subarray(base, base + step) : await backend().get(partKey(row.storageKey, n));
      const out = chunk.subarray(pos - base, Math.min(end - base + 1, chunk.byteLength));
      if (!out.byteLength) return c.error(new Error("Часть файла недоступна"));
      pos += out.byteLength;
      c.enqueue(out);
    },
  });
  headers["content-length"] = String(end - start + 1);
  if (r) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  return new Response(body, { status: r ? 206 : 200, headers });
}
