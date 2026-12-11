import Link from "next/link";
import { requireUser } from "@/server/auth";
import { Notice, PageHeader, Section } from "@/components/ui";
import { ManualCaseForm } from "./form";

export const metadata = { title: "Новое обращение" };

/** Новое обращение без письма на почте комиссии. Права те же, что у регистрации из почты: председатель и секретарь. */
export default async function NewManualCasePage() {
  const u = await requireUser();
  const staff = u.orgRoles.includes("chair") || u.orgRoles.includes("secretary");
  return (
    <>
      <nav className="mb-3 text-[13px] text-ink-3">
        <Link href="/assignments" className="hover:text-petrol">
          Поручения
        </Link>{" "}
        <span aria-hidden>/</span> Новое обращение
      </nav>
      <PageHeader title="Новое обращение" lead="Для письма РКА, которое не пришло на почту комиссии. Если письмо есть в почте, зарегистрируйте его в «Разборе почты»: так сохранится само письмо." />
      {staff ? (
        <Section>
          <ManualCaseForm />
        </Section>
      ) : (
        <Notice tone="warn" title="Заводить обращения может председатель или секретарь" />
      )}
    </>
  );
}
