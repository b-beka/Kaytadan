import { useRef } from "react";
import type { Prefs } from "@kaytadan/core";
import { db, exportAll, importAll, setPrefs, wipeAll, type Backup } from "../lib/db";
import { useUi } from "../lib/ui";
import { useMeaningCheck } from "../lib/meaning";
import { LookPanel } from "../components/LookPanel";
import { LANGS } from "../components/DeckSheet";
import { AccountSection } from "../components/AccountSection";
import { InstallSection } from "../components/InstallSection";
import { ReminderRow } from "../components/ReminderRow";
import type { AuthMode } from "../components/AuthSheet";

const NATIVE: [string, string][] = [["ru", "Русский"], ["kk", "Казахский"], ["uk", "Украинский"], ["en", "Английский"], ["tr", "Турецкий"], ["de", "Немецкий"]];

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return <button className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />;
}

export function Profile({ onAuth }: { onAuth: (mode: AuthMode) => void }) {
  const { prefs, toast, haptic } = useUi();
  const ai = useMeaningCheck();
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<Prefs> | ((p: Prefs) => Partial<Prefs>)) => {
    setPrefs(patch);
    haptic(6);
  };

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
    if (!confirm("Удалить все колоды, карточки и историю на этом устройстве? Если вы вошли в аккаунт, данные снова загрузятся с сервера.")) return;
    await wipeAll();
    await db.kv.put({ key: "seeded", value: true });
    toast("Все данные удалены");
  };

  return (
    <>
      <div className="scr-head"><h2>Настройки</h2></div>

      <AccountSection onAuth={onAuth} />

      <div className="label group-title">Занятия</div>
      <div className="set">
        <div className="set-row">
          <span><b>Новых слов в день</b><small>Повторения не ограничены</small></span>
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
          <span><b>Обратные карточки</b><small>Сначала перевод, вспомнить слово</small></span>
          <Switch on={prefs.reverse} label="Обратные карточки" onChange={(v) => set({ reverse: v })} />
        </div>
        <div className="set-row">
          <span><b>Автоозвучка</b><small>Произносить слово при показе</small></span>
          <Switch on={prefs.autoAudio} label="Автоозвучка" onChange={(v) => set({ autoAudio: v })} />
        </div>
        <div className="set-row">
          <span><b>Язык озвучки по умолчанию</b><small>Для колод без своего языка</small></span>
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
        <ReminderRow />
        <div className="set-row">
          <span><b>Вибрация при свайпе</b><small>На телефонах с Android</small></span>
          <Switch on={prefs.haptics} label="Вибрация" onChange={(v) => set({ haptics: v })} />
        </div>
      </div>

      <InstallSection />

      <div className="label group-title">Оформление</div>
      <LookPanel />

      <div className="label group-title">Данные</div>
      <div className="set">
        <div className="set-row">
          <span><b>Резервная копия</b><small>Все колоды и история в одном файле</small></span>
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
      <p className="about">Kaytadan 0.2 · работает без интернета · колоды хранятся на этом устройстве</p>
    </>
  );
}
