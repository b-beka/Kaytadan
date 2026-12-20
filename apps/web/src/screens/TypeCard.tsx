import { useEffect, useRef, useState } from "react";
import { checkAnswer, formatInterval, preview, type Card, type Grade, type Verdict } from "@kaytadan/core";
import { playWord, useUi } from "../lib/ui";
import { Sentences } from "../components/Sentences";
import { SourceButton } from "../components/Source";
import { useMeaningCheck, type Meaning } from "../lib/meaning";
import { IconEdit, IconSpeak } from "../components/Icons";

/** What the student sees and what they must type: the translation side when studying in reverse. */
export function typePair(card: Card, reverse: boolean): { ask: string; expect: string } {
  return reverse && card.translation ? { ask: card.translation, expect: card.word } : { ask: card.word, expect: card.translation ?? "" };
}

const RESULT: Record<Verdict, { title: string; grade: Grade; cls: string }> = {
  right: { title: "Верно", grade: 2, cls: "good" },
  close: { title: "Почти верно — небольшая опечатка", grade: 1, cls: "hard" },
  wrong: { title: "Неверно", grade: 0, cls: "again" },
};

interface Props {
  card: Card;
  lang: string;
  reverse: boolean;
  subject: boolean;
  stateLabel: string;
  onAnswer: (g: Grade) => void;
  onEdit: () => void;
  onSource: () => void;
  /** a repeat outside the schedule: no "next in …" times */
  free?: boolean;
}

/** Study by typing: the app checks the answer and gives the grade itself. */
export function TypeCard({ card, lang, reverse, subject, stateLabel, onAnswer, onEdit, onSource, free }: Props) {
  const { prefs, haptic } = useUi();
  const { ask, expect } = typePair(card, reverse);
  const [given, setGiven] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [grade, setGrade] = useState<Grade>(0);
  const [checking, setChecking] = useState(false);
  const [meaning, setMeaning] = useState<Meaning | null>(null);
  const ai = useMeaningCheck();
  const input = useRef<HTMLInputElement>(null);
  const intervals = free ? [0, 0, 0, 0] : preview(card, Date.now(), prefs.algorithm);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  const check = (v: Verdict) => {
    setVerdict(v);
    setGrade(RESULT[v].grade);
    haptic(v === "right" ? 8 : 16);
    if (prefs.autoAudio && !reverse) playWord(card.word, lang, card.audioUrl);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checking) return;
    if (verdict) return onAnswer(grade);
    if (!given.trim()) return input.current?.focus();
    const v = checkAnswer(given, expect);
    if (v !== "wrong" || !ai.on) return check(v);
    // letters don't match: maybe it's a synonym or another translation
    setChecking(true);
    const m = await ai.check(ask, expect, given);
    setChecking(false);
    setMeaning(m);
    check(m?.ok ? "right" : "wrong");
  };

  const r = verdict ? (meaning?.ok ? { ...RESULT.right, title: "Верно по смыслу" } : RESULT[verdict]) : null;
  return (
    <>
      <div className="deckarea">
        <div className={`face type-card ${r ? `is-${r.cls}` : ""}`}>
          <div className="face-top">
            <span className="state"><i className={`dot ${card.state}`} />{stateLabel}</span>
            <span className="r">
              <button className="icon-btn" onClick={onEdit} aria-label="Изменить карточку" title="Изменить"><IconEdit /></button>
              <button className="icon-btn" onClick={() => playWord(card.word, lang, card.audioUrl)} aria-label="Произнести" title="Произнести"><IconSpeak /></button>
            </span>
          </div>
          <div className="face-mid">
            <div className={ask.length > 40 ? "tr" : "word"}>{ask}</div>
            {!reverse && card.ipa && <div className="ipa">{card.ipa}</div>}
            {r && (
              <div className="type-result" role="status">
                <b className={r.cls}>{r.title}</b>
                {verdict !== "right" && given && <span className="type-given">Вы написали: <s>{given}</s></span>}
                {meaning?.ok && <span className="type-given">Вы написали: {given}</span>}
                <span className="type-expect">{expect}</span>
                {meaning?.why && <span className="type-why">{meaning.why}</span>}
                <Sentences card={card} />
                <SourceButton card={card} onClick={onSource} />
              </div>
            )}
          </div>
          <span className="face-hint">{r ? "" : subject ? "Напишите ответ" : reverse ? "Напишите слово" : "Напишите перевод"}</span>
        </div>
      </div>
      <form className="type-form" onSubmit={submit}>
        <input
          ref={input}
          value={given}
          onChange={(e) => setGiven(e.target.value)}
          readOnly={!!verdict || checking}
          placeholder="Ваш ответ"
          aria-label="Ваш ответ"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint={verdict ? "next" : "done"}
        />
        {verdict ? (
          <button type="submit" className={`btn ${RESULT[verdict].cls === "good" ? "primary" : ""}`}>
            Дальше {!free && <small className="num">· через {formatInterval(intervals[grade])}</small>}
          </button>
        ) : (
          <button type="submit" className="btn primary" disabled={checking}>{checking ? "Проверяю по смыслу…" : "Проверить"}</button>
        )}
      </form>
      <div className="type-extra">
        {!verdict && !checking && (
          <button type="button" className="link-btn" onClick={() => check("wrong")}>Не знаю, показать ответ</button>
        )}
        {verdict && verdict !== "right" && given.trim() && grade !== 2 && (
          <button type="button" className="link-btn" onClick={() => setGrade(2)}>Я ответил верно, засчитать</button>
        )}
      </div>
    </>
  );
}
