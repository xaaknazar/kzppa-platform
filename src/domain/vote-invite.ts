/** Текст персонального приглашения к голосованию (RU/KK), как в практике Комиссии. */

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function fmtAlmaty(d: Date) {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Almaty", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
}

export interface InviteText {
  subject: string;
  text: string;
  html: string;
}

const fmtLong = (d: Date, lang: "ru" | "kk") => {
  const date = new Intl.DateTimeFormat(lang === "kk" ? "kk-KZ" : "ru-RU", { timeZone: "Asia/Almaty", day: "numeric", month: "long", year: "numeric" }).format(d).replace(/\s*г\.?$/, "");
  const time = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Almaty", hour: "2-digit", minute: "2-digit" }).format(d);
  return lang === "kk" ? `${date}, ${time} (UTC+5)` : `${date} года, ${time} (UTC+5)`;
};

/**
 * Текст приглашения (чистая функция — проверяется тестами). Повторяет письмо, которое Комиссия
 * рассылала до платформы: кто исполнитель, персональная ссылка, варианты ответа, начало и окончание.
 */
export function inviteText(p: {
  lang: "ru" | "kk";
  caseNo: string;
  applicant: string;
  executor?: string | null;
  /** Коллективное поручение: все исполнители (первым — ответственный). */
  executors?: string[];
  round: number;
  link: string;
  start: Date | null;
  until: Date | null;
  hours: number;
  orgName: string;
  greetRu: string;
  greetKk: string;
}): InviteText {
  const kk = p.lang === "kk";
  const n = String(Number(p.caseNo) || p.caseNo);
  const round = p.round > 1 ? (kk ? ` (${p.round}-тур)` : ` (${p.round}-й тур)`) : "";
  const subject = kk ? `РАА Комиссиясы — № ${n} өтініш бойынша дауыс беру (${p.applicant})` : `Комиссия РКА — голосование по обращению № ${n} (${p.applicant})`;
  const greet = kk ? p.greetKk : p.greetRu;
  const many = (p.executors?.length ?? 0) > 1;
  const who = many ? p.executors!.join(", ") : p.executor;
  const lead = kk
    ? `РАА Комиссиясының дауыс беруіне адвокат ${p.applicant} № ${n} өтініші бойынша қорытынды шығарылады${round}.${who ? ` ${many ? "Орындаушылар" : "Орындаушы"} — ${who}.` : ""}`
    : `На голосование Комиссии РКА выносится заключение по обращению № ${n} адвоката ${p.applicant}${round}.${who ? ` ${many ? "Исполнители" : "Исполнитель"} — ${who}.` : ""}`;
  const linkLabel = kk ? "Сіздің жеке сілтемеңіз (қорытынды, материалдар және дауыс беру):" : "Ваша персональная ссылка (заключение, материалы и голосование):";
  const options = kk
    ? "Жауап нұсқалары: «Жақтаймын», «Қарсымын», «Қалыс қаламын». Жеке сілтемені басқа адамдарға жібермеуіңізді сұраймыз. Кіру қажет емес; берілген дауыс өзгертілмейді."
    : "Варианты ответа: «За», «Против», «Воздержался». Просьба не пересылать персональную ссылку другим лицам. Вход на платформу не нужен; поданный голос изменить нельзя.";
  const timing: string[] =
    p.start && p.until
      ? kk
        ? [`Дауыс берудің басталуы: ${fmtLong(p.start, "kk")}.`, `Дауыс берудің аяқталуы: ${fmtLong(p.until, "kk")}.`, `Ұзақтығы — ${p.hours} сағат.`]
        : [`Начало голосования: ${fmtLong(p.start, "ru")}.`, `Окончание голосования: ${fmtLong(p.until, "ru")}.`, `Продолжительность — ${p.hours} ч.`]
      : [kk ? `Дауыс беру мерзімі — барлық мүшелерге жіберілген сәттен бастап ${p.hours} сағат.` : `Срок голосования — ${p.hours} ч с момента рассылки всем членам Комиссии.`];
  const text = [greet, "", lead, "", linkLabel, p.link, "", options, "", ...timing, "", p.orgName].join("\n");
  const html = `<div style="font:15px/1.6 Arial,sans-serif;color:#17202b;max-width:560px">
<p>${esc(greet)}</p>
<p>${esc(lead)}</p>
<p style="margin:22px 0"><a href="${esc(p.link)}" style="background:#0f4c5c;color:#fff;text-decoration:none;padding:11px 18px;border-radius:6px;display:inline-block">${esc(kk ? "Қорытындыны ашу және дауыс беру" : "Открыть заключение и проголосовать")}</a></p>
<p style="font-size:13px;color:#3d4856">${esc(linkLabel)}<br><a href="${esc(p.link)}">${esc(p.link)}</a></p>
<p>${esc(options)}</p>
<p>${timing.map(esc).join("<br>")}</p>
<p>${esc(p.orgName)}</p></div>`;
  return { subject, text, html };
}
