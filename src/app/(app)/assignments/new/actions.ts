"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth";
import { registerManualCase } from "@/server/services/manual-case";

export type ManualCaseResult = { ok: true; caseId: string } | { ok: false; error: string };

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

/** Новое обращение без письма на почте комиссии: поля и файлы одной формой. */
export async function registerManualCaseAction(form: FormData): Promise<ManualCaseResult> {
  const u = await requireUser();
  const lang = str(form, "lang");
  const files = await Promise.all(
    form
      .getAll("files")
      .filter((x): x is File => typeof x === "object" && x !== null && "arrayBuffer" in x && (x as File).size > 0)
      .map(async (f) => ({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) })),
  );
  const r = await registerManualCase(u, {
    applicant: str(form, "applicant") ?? "",
    rkaNumber: str(form, "rkaNumber"),
    rkaDate: str(form, "rkaDate"),
    receivedAt: str(form, "receivedAt"),
    collegium: str(form, "collegium"),
    summary: str(form, "summary"),
    lang: lang === "ru" || lang === "kk" ? lang : null,
    files,
    idempotencyKey: str(form, "idempotencyKey") ?? crypto.randomUUID(),
  });
  if (!r.ok) return { ok: false, error: r.error };
  revalidatePath("/assignments");
  revalidatePath("/registry");
  revalidatePath("/", "layout");
  return { ok: true, caseId: r.data.caseId };
}
