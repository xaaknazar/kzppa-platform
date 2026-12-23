import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth";
import { acceptMaterialPart } from "@/server/services/materials";

export const dynamic = "force-dynamic";

/** Одна часть файла, прикладываемого к делу. Права проверяются на каждую часть. */
export async function PUT(req: Request, { params }: { params: Promise<{ uploadId: string }> }) {
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host")) return NextResponse.json({ error: "Запрос отклонён" }, { status: 403 });
  const u = await getSessionUser();
  if (!u) return NextResponse.json({ error: "Требуется вход" }, { status: 401 });
  const { uploadId } = await params;
  const part = Number(new URL(req.url).searchParams.get("part") ?? NaN);
  try {
    const err = await acceptMaterialPart(u, uploadId, part, new Uint8Array(await req.arrayBuffer()));
    return err ? NextResponse.json({ error: err }, { status: 400 }) : NextResponse.json({ ok: true });
  } catch (e) {
    console.error("material.part", uploadId, part, (e as Error).message);
    return NextResponse.json({ error: "Хранилище не приняло часть файла" }, { status: 502 });
  }
}
