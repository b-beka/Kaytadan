import { SESSION_SIZES, type Prefs } from "@kaytadan/core";
import { setPrefs } from "../lib/db";
import { useUi } from "../lib/ui";
import { Sheet } from "./Sheet";
import { Switch } from "./Switch";
import { LangToggle } from "./LangToggle";

const NAME: Record<number, string> = { 0: "План", [-1]: "Все" };

/** Settings of the study screen: how many cards at a time, in which order, which side first. */
export function SessionSheet({ open, course, onClose, onHelp }: { open: boolean; /** the cards have a Russian version */ course?: boolean; onClose: () => void; onHelp: () => void }) {
  const { prefs, haptic } = useUi();
  const set = (patch: Partial<Prefs>) => {
    setPrefs(patch);
    haptic(6);
  };
  const size = prefs.sessionSize;
  return (
    <Sheet open={open} title="Настройки занятия" onClose={onClose}>
      <div className="field">
        <span className="label">Сколько карточек за раз</span>
        <div className="seg" role="group" aria-label="Сколько карточек за раз" style={{ ["--n" as string]: SESSION_SIZES.length }}>
          {SESSION_SIZES.map((n) => (
            <button key={n} aria-pressed={size === n} onClick={() => set({ sessionSize: n })}>{NAME[n] ?? n}</button>
          ))}
        </div>
        <small className="note">
          {size === 0
            ? `Все повторения на сегодня и до ${prefs.dailyNew} новых в каждой теме. Если близко экзамен, новых может быть больше.`
            : size < 0
              ? "Все карточки, которые пора повторить, и все новые сразу, без дневного предела."
              : `Занятие из ${size} карточек. Потом можно взять ещё столько же.`}
        </small>
      </div>
      <div className="set">
        {course && (
          <div className="set-row">
            <span><b>Язык карточек</b><small>Вопросы и ответы курса на английском или на русском</small></span>
            <LangToggle />
          </div>
        )}
        <div className="set-row">
          <span><b>Перемешивать</b><small>Карточки идут вразброс, а не по порядку</small></span>
          <Switch on={prefs.shuffle} label="Перемешивать" onChange={(v) => set({ shuffle: v })} />
        </div>
        <div className="set-row">
          <span><b>Синонимы подряд</b><small>Слова с одинаковым переводом идут одно за другим</small></span>
          <Switch on={prefs.synonyms} label="Синонимы подряд" onChange={(v) => set({ synonyms: v })} />
        </div>
        <div className="set-row">
          <span><b>Сначала ответ</b><small>Видите ответ или перевод, вспоминаете вопрос или слово</small></span>
          <Switch on={prefs.reverse} label="Сначала ответ" onChange={(v) => set({ reverse: v })} />
        </div>
        <div className="set-row">
          <span><b>Автоозвучка</b><small>Произносить при показе карточки</small></span>
          <Switch on={prefs.autoAudio} label="Автоозвучка" onChange={(v) => set({ autoAudio: v })} />
        </div>
        <div className="set-row">
          <span><b>Как учиться</b><small>Что значат кнопки и смахивания</small></span>
          <button className="link" onClick={onHelp}>Открыть</button>
        </div>
      </div>
    </Sheet>
  );
}
