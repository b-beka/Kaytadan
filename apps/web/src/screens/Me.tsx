import { useRef } from "react";
import type { Card, PracticeItem, Prefs } from "@kaytadan/core";
import { db, exportAll, importAll, setPrefs, wipeAll, type Backup } from "../lib/db";
import { useUi } from "../lib/ui";
import { useMeaningCheck } from "../lib/meaning";
import { LookPanel } from "../components/LookPanel";
import { LANGS } from "../components/DeckSheet";
import { AccountSection } from "../components/AccountSection";
import { AdminPanel } from "../components/AdminPanel";
import { InstallSection } from "../components/InstallSection";
import { ReminderRow } from "../components/ReminderRow";
import { Switch } from "../components/Switch";
import { ServerStatus } from "../components/ServerStatus";
import { SubHead } from "../components/SubHead";
import type { AuthMode } from "../components/AuthSheet";
import { useAccount } from "../lib/account";
import { MyStats } from "./Stats";

const NATIVE: [string, string][] = [["ru", "Русский"], ["kk", "Казахский"], ["uk", "Украинский"], ["en", "Английский"], ["tr", "Турецкий"], ["de", "Немецкий"]];

export type MePage = "stats" | "study" | "look" | "account" | "data" | "server";
const TITLES: Record<MePage, string> = { stats: "Прогресс", study: "Учёба", look: "Оформление", account: "Аккаунт", data: "Приложение и данные", server: "Сервер" };

/** "Я": a short menu; every group of settings opens on its own page. */
export function Me({ page, onPage, onBack, onAuth, onEditCard, onPractice }: {
  page?: MePage; onPage: (p: MePage) => void; onBack: () => void; onAuth: (mode: AuthMode) => void;
  onEditCard: (card: Card) => void; onPractice: (items: PracticeItem[]) => void;
}) {
  const { server, user } = useAccount();
  const admin = server === "online" && !!user?.isAdmin;
  if (page && (page !== "server" || admin))
    return (
      <>
        <SubHead title={TITLES[page]} onBack={onBack} />
        {page === "stats" ? <MyStats onEditCard={onEditCard} onPractice={onPractice} />
          : page === "study" ? <StudySettings />
          : page === "look" ? <LookPanel />
          : page === "account" ? <AccountSection onAuth={onAuth} />
          : page === "server" ? <AdminPanel meId={user!.id} />
          : <DataSettings />}
      </>
    );
  const rows: [MePage, string][] = [
    ["stats", "Что вы знаете, план повторений, трудные карточки"],
    ["study", "Новых в день, повторения, озвучка, напоминание"],
    ["look", "Светлое или тёмное, цвета, вид карточек"],
    ["account", user ? `${user.login} · синхронизация` : server === "offline" ? "Сервер недоступен, всё хранится на устройстве" : "Войти, чтобы учиться на всех устройствах"],
    ["data", "Установка, резервная копия"],
    ...(admin ? [["server", "Участники, их прогресс, приглашения"] as [MePage, string]] : []),
  ];
  return (
    <>
      <div className="scr-head"><h2>Я</h2></div>
      <div className="list">
        {rows.map(([p, text]) => (
          <button className="item plan-row" key={p} onClick={() => onPage(p)}>
            <span><b>{TITLES[p]}</b><small>{text}</small></span>
            <span className="chev" aria-hidden="true" />
          </button>
        ))}
      </div>
      <ServerStatus />
    </>
  );
}

function StudySettings() {
  const { prefs, haptic } = useUi();
  const ai = useMeaningCheck();
  const set = (patch: Partial<Prefs> | ((p: Prefs) => Partial<Prefs>)) => {
    setPrefs(patch);
    haptic(6);
  };

  return (
      <div className="set">
        <div className="set-row">
          <span><b>Новых карточек в день</b><small>В каждой теме, для занятия по плану. Если близко экзамен, будет больше</small></span>
          <span className="stepper">
            <button onClick={() => set((p) => ({ dailyNew: Math.max(0, p.dailyNew - 5) }))} aria-label="Меньше">−</button>
            <output className="num">{prefs.dailyNew}</output>
            <button onClick={() => set((p) => ({ dailyNew: Math.min(100, p.dailyNew + 5) }))} aria-label="Больше">+</button>
          </span>
        </div>
        <div className="set-row">
          <span><b>Алгоритм повторений</b><small>{prefs.algorithm === "fsrs" ? "FSRS — точнее, меньше лишних повторений" : "SM-2 — классический, как в старом Anki"}</small></span>
          <select value={prefs.algorithm} onChange={(e) => set({ algorithm: e.target.value as "fsrs" | "sm2" })} aria-label="Алгоритм повторений">
            <option value="fsrs">FSRS</option>
            <option value="sm2">SM-2</option>
          </select>
        </div>
        <div className="set-row">
          <span><b>Обратные карточки</b><small>Сначала перевод или ответ, вспомнить слово</small></span>
          <Switch on={prefs.reverse} label="Обратные карточки" onChange={(v) => set({ reverse: v })} />
        </div>
        <div className="set-row">
          <span><b>Автоозвучка</b><small>Произносить слово при показе</small></span>
          <Switch on={prefs.autoAudio} label="Автоозвучка" onChange={(v) => set({ autoAudio: v })} />
        </div>
        <div className="set-row">
          <span><b>Язык озвучки по умолчанию</b><small>Для тем без своего языка</small></span>
          <select value={prefs.speechLang} onChange={(e) => set({ speechLang: e.target.value })} aria-label="Язык озвучки">
            {LANGS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </div>
        <div className="set-row">
          <span><b>Дополнять слова из словарей</b><small>Транскрипция, пример, произношение — когда есть связь с сервером</small></span>
          <Switch on={prefs.autoEnrich} label="Дополнять слова" onChange={(v) => set({ autoEnrich: v })} />
        </div>
        {ai.available && (
          <div className="set-row">
            <span><b>Проверять ответы по смыслу</b><small>Если письменный ответ не совпал буква в букву, ИИ сервера решит, подходит ли он: синоним или другой перевод засчитается. Карточка и ваш ответ отправляются в сервис ИИ.</small></span>
            <Switch on={prefs.meaningCheck} label="Проверять ответы по смыслу" onChange={(v) => set({ meaningCheck: v })} />
          </div>
        )}
        <div className="set-row">
          <span><b>Мой язык</b><small>На него переводит ИИ, если он подключён</small></span>
          <select value={prefs.nativeLang} onChange={(e) => set({ nativeLang: e.target.value })} aria-label="Мой язык">
            {NATIVE.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </div>
        <div className="set-row">
          <span><b>Язык курсов</b><small>Вопросы, ответы и объяснения в курсах по билетам</small></span>
          <select value={prefs.courseLang} onChange={(e) => set({ courseLang: e.target.value as "en" | "ru" })} aria-label="Язык курсов">
            <option value="en">English</option>
            <option value="ru">Русский</option>
          </select>
        </div>
        <ReminderRow />
        <div className="set-row">
          <span><b>Вибрация при свайпе</b><small>На телефонах с Android</small></span>
          <Switch on={prefs.haptics} label="Вибрация" onChange={(v) => set({ haptics: v })} />
        </div>
      </div>
  );
}

function DataSettings() {
  const { toast } = useUi();
  const fileRef = useRef<HTMLInputElement>(null);
  const download = async () => {
    const data = await exportAll();
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `kaytadan-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(`Сохранено: ${data.cards.length} карточек`);
  };
  const restore = async (f: File | undefined) => {
    if (!f) return;
    try {
      const data = JSON.parse(await f.text()) as Backup;
      if (!confirm(`Заменить все данные на этом устройстве копией от ${new Date(data.exportedAt).toLocaleString("ru-RU")}?`)) return;
      await importAll(data);
      toast("Данные восстановлены");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Не удалось прочитать файл");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  const wipe = async () => {
    if (!confirm("Удалить все темы, карточки и историю на этом устройстве? Если вы вошли в аккаунт, данные снова загрузятся с сервера.")) return;
    await wipeAll();
    await db.kv.put({ key: "seeded", value: true });
    toast("Все данные удалены");
  };

  return (
    <>
      <InstallSection />

      <div className="label group-title">Данные</div>
      <div className="set">
        <div className="set-row">
          <span><b>Резервная копия</b><small>Все темы и история в одном файле</small></span>
          <button className="link" onClick={download}>Сохранить</button>
        </div>
        <div className="set-row">
          <span><b>Восстановить из копии</b><small>Заменит данные на этом устройстве</small></span>
          <button className="link" onClick={() => fileRef.current?.click()}>Выбрать файл</button>
          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => restore(e.target.files?.[0])} />
        </div>
        <div className="set-row">
          <span><b>Удалить все данные</b><small>Только на этом устройстве</small></span>
          <button className="link danger" onClick={wipe}>Удалить</button>
        </div>
      </div>
      <p className="about">Kaytadan 0.3 · работает без интернета · всё хранится на этом устройстве</p>
    </>
  );
}
