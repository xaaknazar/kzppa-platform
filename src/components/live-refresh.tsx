"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** Обновляет данные страницы, пока она открыта на экране; введённое в формах не теряется. */
export function LiveRefresh({ seconds = 20, at }: { seconds?: number; at: string }) {
  const router = useRouter();
  const [now, setNow] = useState<string | null>(null);
  useEffect(() => setNow(new Date(at).toLocaleTimeString("ru-RU", { timeZone: "Asia/Almaty" })), [at]);
  useEffect(() => {
    const tick = () => document.visibilityState === "visible" && router.refresh();
    const t = setInterval(tick, seconds * 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [router, seconds]);
  return <span className="text-[12.5px] text-ink-3 tnum">Обновляется само{now ? ` · ${now}` : ""}</span>;
}
