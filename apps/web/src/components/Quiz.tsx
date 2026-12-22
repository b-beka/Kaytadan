import { useEffect, useRef, useState } from "react";
import { checkAnswer, shuffle, type Verdict } from "@kaytadan/core";
import type { TestRun } from "../lib/testRun";
import { useUi } from "../lib/ui";
import { useMeaningCheck, type Meaning } from "../lib/meaning";
import { testAnswer } from "../lib/weak";

/** `id`: the card the question was made from; its mistakes are shown in "Слабые места" */
/** `own`: a real test question with its own options; answering it counts as studying */
export interface ChoiceQuestion { id?: string; q: string; options: string[]; answer: number; explain?: string; own?: boolean }
export interface TypedQuestion { id?: string; q: string; a: string; explain?: string; own?: boolean }
interface Miss<T = unknown> { q: string; right: string; given: string; from: T }

/** Percent of right answers and a mark on the 5-point scale: 90%+ → 5, 75%+ → 4, 50%+ → 3, otherwise 2. */
export function grade(right: number, total: number): { percent: number; mark: number } {
  const percent = total ? Math.round((right / total) * 100) : 0;
  return { percent, mark: percent >= 90 ? 5 : percent >= 75 ? 4 : percent >= 50 ? 3 : 2 };
}

function Score({ right, total, misses, saved, onNew, onRestart, onMissed, newLabel }: {
  right: number; total: number; misses: Miss[]; saved: boolean; onNew: () => void; onRestart: () => void; onMissed: () => void; newLabel: string;
}) {
  const { percent, mark } = grade(right, total);
  return (
    <>
      <div className="quiz-score">
        <span>Тест завершён</span>
        <b>{percent}%</b>
        <span>Правильно {right} из {total} · оценка {mark}</span>
      </div>
      {misses.length > 0 && (
        <div>
          <div className="label" style={{ marginBottom: 6 }}>Ошибки — их стоит повторить</div>
          <div className="list doc-cards">
            {misses.map((m, i) => (
              <div className="item" key={i}>
                <b>{m.q}</b> — {m.right}
                {m.given && <small>Ваш ответ: {m.given}</small>}
              </div>
            ))}
          </div>
          {saved && <p className="note" style={{ marginTop: 8 }}>Они сохранены в «Слабых местах» темы.</p>}
        </div>
      )}
      {misses.length > 0 && <button className="btn primary" onClick={onMissed}>Повторить ошибки · {misses.length}</button>}
      <div className="btn-row">
        <button className="btn" onClick={onNew}>{newLabel}</button>
        <button className={`btn ${misses.length ? "" : "primary"}`} onClick={onRestart}>Пройти заново</button>
      </div>
    </>
  );
}

/** One question with its options; keys 1–9 choose, after that Enter presses the focused "next" button. */
export function Question({ q, options, answer, chosen, onChoose }: { q: string; options: string[]; answer: number; chosen: number | null; onChoose: (k: number) => void }) {
  useEffect(() => {
    if (chosen !== null) return;
    const on = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest?.("input, textarea, select") || document.querySelector(".sheet.open:not(:has(.quiz-opts))")) return;
      const k = Number(e.key) - 1;
      if (k >= 0 && k < options.length) onChoose(k);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });
  return (
    <>
      <p className="quiz-q">{q}</p>
      <div className="quiz-opts">
        {options.map((o, k) => {
          const state = chosen === null ? "" : k === answer ? "right" : k === chosen ? "wrong" : "";
          return (
            <button key={k} className={`quiz-opt ${state}`} disabled={chosen !== null} onClick={() => onChoose(k)}>
              {state && <span className="mark">{state === "wrong" ? "ваш ответ" : "верно"}</span>}
              {o}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** Multiple choice; questions and their options are shuffled on every run. */
export function Quiz({ questions, start, onNew, newLabel = "Другой тест", onResult, onProgress }: {
  questions: ChoiceQuestion[]; onNew: () => void; newLabel?: string; /** the whole test was taken (not the repeat of mistakes) */ onResult?: (right: number, total: number) => void;
  /** continue a test that was left unfinished */
  start?: TestRun;
  /** the test on its own page: where it is now, so it can be continued later; null when it is over */
  onProgress?: (run: TestRun | null) => void;
}) {
  const { prefs } = useUi();
  const mix = (list: ChoiceQuestion[]) =>
    shuffle(list).map((q) => {
      const order = shuffle(q.options.map((_, k) => k));
      return { ...q, options: order.map((k) => q.options[k]), answer: order.indexOf(q.answer) };
    });
  const missOf = (from: ChoiceQuestion, given: string) => ({ q: from.q, right: from.options[from.answer], given, from });
  const [order, setOrder] = useState(() => start?.order ?? mix(questions));
  const [i, setI] = useState(start?.i ?? 0);
  const [chosen, setChosen] = useState<number | null>(null);
  const [misses, setMisses] = useState<Miss<ChoiceQuestion>[]>(() => (start?.misses ?? []).filter(([k]) => start?.order[k]).map(([k, given]) => missOf(start!.order[k], given)));
  const over = i >= order.length;
  useEffect(() => {
    if (over) onProgress?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over]);

  const restart = (list = questions) => {
    setOrder(mix(list));
    setI(0);
    setChosen(null);
    setMisses([]);
  };
  if (over) return <Score right={order.length - misses.length} total={order.length} misses={misses} saved={misses.some((m) => m.from.id)} onNew={onNew} onRestart={() => restart()} onMissed={() => restart(misses.map((m) => m.from))} newLabel={newLabel} />;

  const q = order[i];
  const answer = (k: number) => {
    const all = k === q.answer ? misses : [...misses, missOf(q, q.options[k])];
    setChosen(k);
    setMisses(all);
    testAnswer(q.id, k === q.answer, q.own ? prefs.algorithm : undefined);
    // the repeat of mistakes is short and isn't kept
    if (order.length === questions.length) onProgress?.({ order, i: i + 1, misses: all.map((m) => [order.indexOf(m.from), m.given]) });
  };
  const answered = i + (chosen === null ? 0 : 1);
  const finish = () => {
    setOrder(order.slice(0, answered));
    setI(answered);
    setChosen(null);
  };
  const next = () => {
    if (i === order.length - 1 && order.length === questions.length) onResult?.(order.length - misses.length, order.length);
    setI(i + 1);
    setChosen(null);
  };
  return (
    <>
      <div className="quiz-head">
        <span>Вопрос {i + 1} из {order.length}</span>
        <span>Ошибок: {misses.length}</span>
      </div>
      {onProgress && <div className="progress"><i style={{ width: `${(answered / order.length) * 100}%` }} /></div>}
      <Question q={q.q} options={q.options} answer={q.answer} chosen={chosen} onChoose={answer} />
      {chosen !== null && (
        <>
          {q.explain && <p className="note">{q.explain}</p>}
          <button className="btn primary" autoFocus onClick={next}>{i === order.length - 1 ? "Результат" : "Дальше"}</button>
        </>
      )}
      {onProgress && (
        <div className="quiz-foot">
          <button className="link-btn" onClick={onNew}>{newLabel}</button>
          {answered > 0 && answered < order.length && <button className="link-btn" onClick={finish}>Завершить и показать результат</button>}
        </div>
      )}
    </>
  );
}

const VERDICT: Record<Verdict, [string, string]> = { right: ["Верно", "good"], close: ["Верно, но с опечаткой", "hard"], wrong: ["Неверно", "again"] };

/** Written test: the answer is typed and checked; a small typo still counts. */
export function TypedQuiz({ items, onNew, newLabel = "Другой тест", onResult }: {
  items: TypedQuestion[]; onNew: () => void; newLabel?: string; onResult?: (right: number, total: number) => void;
}) {
  const { prefs } = useUi();
  const [order, setOrder] = useState(() => shuffle(items));
  const [i, setI] = useState(0);
  const [given, setGiven] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [misses, setMisses] = useState<Miss<TypedQuestion>[]>([]);
  const [checking, setChecking] = useState(false);
  const [meaning, setMeaning] = useState<Meaning | null>(null);
  const ai = useMeaningCheck();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [i]);

  const restart = (list = items) => {
    setOrder(shuffle(list));
    setI(0);
    setGiven("");
    setVerdict(null);
    setMeaning(null);
    setMisses([]);
  };
  if (i >= order.length) return <Score right={order.length - misses.length} total={order.length} misses={misses} saved={misses.some((m) => m.from.id)} onNew={onNew} onRestart={() => restart()} onMissed={() => restart(misses.map((m) => m.from))} newLabel={newLabel} />;

  const q = order[i];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checking) return;
    if (verdict) {
      if (i === order.length - 1 && order.length === items.length) onResult?.(order.length - misses.length, order.length);
      setI(i + 1);
      setGiven("");
      setVerdict(null);
      setMeaning(null);
      return;
    }
    if (!given.trim()) return;
    let v = checkAnswer(given, q.a);
    if (v === "wrong" && ai.on) {
      setChecking(true);
      const m = await ai.check(q.q, q.a, given);
      setChecking(false);
      setMeaning(m);
      if (m?.ok) v = "right";
    }
    setVerdict(v);
    testAnswer(q.id, v !== "wrong", q.own ? prefs.algorithm : undefined);
    if (v === "wrong") setMisses((m) => [...m, { q: q.q, right: q.a, given: given.trim(), from: q }]);
  };
  return (
    <>
      <div className="quiz-head">
        <span>Вопрос {i + 1} из {order.length}</span>
        <span>Ошибок: {misses.length}</span>
      </div>
      <p className="quiz-q">{q.q}</p>
      <form className="type-form" onSubmit={submit}>
        <input ref={input} value={given} onChange={(e) => setGiven(e.target.value)} readOnly={!!verdict || checking} placeholder="Ваш ответ" aria-label="Ваш ответ" autoComplete="off" autoCapitalize="off" spellCheck={false} />
        <button type="submit" className="btn primary" disabled={checking}>{checking ? "Проверяю…" : verdict ? (i === order.length - 1 ? "Результат" : "Дальше") : "Ответить"}</button>
      </form>
      {verdict && (
        <div className="type-result" role="status" style={{ justifyItems: "start" }}>
          <b className={VERDICT[verdict][1]}>{meaning?.ok ? "Верно по смыслу" : VERDICT[verdict][0]}</b>
          {(verdict !== "right" || meaning?.ok) && <span>{meaning?.ok ? "Ожидалось" : "Правильно"}: <b>{q.a}</b></span>}
          {meaning?.why && <span className="type-why">{meaning.why}</span>}
          {q.explain && <p className="note" style={{ margin: 0 }}>{q.explain}</p>}
        </div>
      )}
    </>
  );
}
