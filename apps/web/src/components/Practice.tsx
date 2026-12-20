import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  buildable, checkAnswer, learnAnswer, optionsFor, pairRounds, scramble, shuffle, trueFalseRound, wrongList,
  type Deck, type LearnCard, type PracticeItem, type Verdict,
} from "@kaytadan/core";
import { db } from "../lib/db";
import { useMeaningCheck, type Meaning } from "../lib/meaning";
import { isLong, playWord, plural, useUi } from "../lib/ui";
import { TopicPick, useTopicPick } from "./TopicPick";
import { Sheet } from "./Sheet";
import { IconSpeak } from "./Icons";

export type Mode = "cram" | "learn" | "pairs" | "truefalse" | "dictation" | "build";

const MODES: { id: Mode; title: string; text: string; words?: boolean }[] = [
  { id: "cram", title: "Выбывание", text: "Пройдите всю тему: что знаете — выбывает, что не знаете — идёт на следующий круг, пока не останется ни одной." },
  { id: "learn", title: "Заучивание", text: "Сначала узнайте ответ среди вариантов, потом напишите его сами." },
  { id: "pairs", title: "Подбор пар", text: "Соедините слова с переводами на время." },
  { id: "truefalse", title: "Верно или нет", text: "Быстро решайте, подходит ли перевод к слову." },
  { id: "dictation", title: "Диктант", text: "Слово звучит — напишите его.", words: true },
  { id: "build", title: "Собери слово", text: "Соберите слово из перемешанных букв по переводу.", words: true },
];
const COUNTS = [10, 20, 0] as const;

interface Props { open: boolean; decks: Deck[]; defaultDeckId?: string; startMode?: Mode | null; /** go over exactly these cards, whatever topic they are in */ startItems?: PracticeItem[]; onClose: () => void; onTest: () => void }

/** Extra ways to go over a deck. None of them changes when cards come up on the study screen. */
export function PracticeSheet({ open, decks, defaultDeckId, startMode, startItems, onClose, onTest }: Props) {
  const { prefs } = useUi();
  const [run, setRun] = useState<{ mode: Mode; items: PracticeItem[]; lang: string; title?: string } | null>(null);
  // a mode asked for from outside opens once; "Другой режим" then shows the list
  const [auto, setAuto] = useState<Mode | null>(null);
  useEffect(() => {
    if (!open) setRun(null);
    else if (startItems) setRun({ mode: "cram", items: shuffle(startItems), lang: prefs.speechLang, title: "Слабые места" });
    else setAuto(startMode ?? null);
  }, [open, startMode, startItems]);
  const title = run ? run.title ?? MODES.find((m) => m.id === run.mode)!.title : "Тренировки";
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      {open && !run && <Menu decks={decks} defaultDeckId={defaultDeckId} startMode={auto} onStart={(r) => { setAuto(null); setRun(r); }} onTest={onTest} />}
      {run && <Runner key={`${run.mode}-${run.items.length}`} {...run} onMenu={() => setRun(null)} />}
    </Sheet>
  );
}

function Menu({ decks, defaultDeckId, startMode, onStart, onTest }: {
  decks: Deck[]; defaultDeckId?: string; startMode?: Mode | null; onTest: () => void;
  onStart: (r: { mode: Mode; items: PracticeItem[]; lang: string }) => void;
}) {
  const { prefs } = useUi();
  const live = decks.filter((d) => !d.deleted && !d.archived);
  // several topics at once: their cards are mixed together
  const [deckIds, setDeckIds] = useTopicPick(live, defaultDeckId, !!startMode);
  const [count, setCount] = useState<number>(() => Number(localStorage.getItem("kaytadan-practice-count") ?? 20));
  const chosen = live.filter((d) => deckIds.includes(d.id));
  const idsKey = deckIds.join(",");
  const cards = useLiveQuery(
    () => (deckIds.length ? db.cards.where("deckId").anyOf(deckIds).filter((c) => !c.deleted && !!c.word.trim() && !!c.translation?.trim()).toArray() : []),
    [idsKey],
  );
  const items: PracticeItem[] = useMemo(() => {
    const langOf = new Map(chosen.map((d) => [d.id, d.lang || prefs.speechLang]));
    return (cards ?? []).map((c) => ({ id: c.id, q: c.word.trim(), a: c.translation!.trim(), example: c.example, audioUrl: c.audioUrl, wrong: wrongList(c.wrong), lang: langOf.get(c.deckId) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, idsKey]);
  // dictation and word building are for language topics only
  const subjectIds = new Set(chosen.filter((d) => d.kind === "subject").map((d) => d.id));
  const wordIds = new Set((cards ?? []).filter((c) => !subjectIds.has(c.deckId)).map((c) => c.id));
  const subject = chosen.length > 0 && subjectIds.size === chosen.length;
  const lang = chosen[0]?.lang || prefs.speechLang;

  const start = (mode: Mode) => {
    const words = MODES.find((m) => m.id === mode)?.words;
    let pool = words ? items.filter((i) => wordIds.has(i.id)) : items;
    if (mode === "build") pool = pool.filter((i) => buildable(i.q));
    pool = shuffle(pool);
    if (count) pool = pool.slice(0, count);
    onStart({ mode, items: pool, lang });
  };
  // "Выбывание" from the study screen opens straight into the mode
  const auto = useRef(false);
  useEffect(() => {
    if (startMode && !auto.current && cards && items.length >= 2) {
      auto.current = true;
      start(startMode);
    }
  });

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <TopicPick
        decks={live}
        value={deckIds}
        onChange={setDeckIds}
        note={`${items.length} ${plural(items.length, "карточка", "карточки", "карточек")} с ответом. Тренировки не меняют расписание повторений.`}
      />
      <div className="field">
        <label>Сколько карточек за раз</label>
        <div className="seg" role="group" aria-label="Сколько карточек" style={{ ["--n" as string]: 3 }}>
          {COUNTS.map((n) => (
            <button key={n} aria-pressed={count === n} onClick={() => { setCount(n); localStorage.setItem("kaytadan-practice-count", String(n)); }}>
              {n ? n : "Все"}
            </button>
          ))}
        </div>
      </div>
      <div className="list modes">
        {MODES.map((m) => {
          const off = items.length < 2 || (m.words && subject) || (m.id === "build" && !items.some((i) => wordIds.has(i.id) && buildable(i.q)));
          return (
            <button className="item mode-row" key={m.id} disabled={off} onClick={() => start(m.id)}>
              <b>{m.title}</b>
              <small>{m.words && subject ? "Для языковых тем" : m.text}</small>
            </button>
          );
        })}
        <button className="item mode-row" onClick={onTest}>
          <b>Тест с оценкой</b>
          <small>Вопросы с вариантами или письменные, в конце — процент и оценка.</small>
        </button>
      </div>
      {items.length < 2 && <p className="note">Нужно хотя бы 2 карточки с переводом или ответом.</p>}
    </div>
  );
}

interface Miss { q: string; a: string; given?: string }
interface Result { title: string; big: string; line: string; misses: Miss[] }

function Runner({ mode, items, lang, onMenu }: { mode: Mode; items: PracticeItem[]; lang: string; onMenu: () => void }) {
  const [result, setResult] = useState<Result | null>(null);
  const [round, setRound] = useState(0);
  const again = () => {
    setResult(null);
    setRound((r) => r + 1);
  };
  if (result) return <Summary r={result} onAgain={again} onMenu={onMenu} />;
  const p = { items, lang, onDone: setResult };
  return (
    <>
      {mode === "cram" && <Cram key={round} {...p} />}
      {mode === "learn" && <Learn key={round} {...p} />}
      {mode === "pairs" && <Pairs key={round} {...p} />}
      {mode === "truefalse" && <TrueFalseMode key={round} {...p} />}
      {mode === "dictation" && <Dictation key={round} {...p} />}
      {mode === "build" && <Build key={round} {...p} />}
    </>
  );
}

function Summary({ r, onAgain, onMenu }: { r: Result; onAgain: () => void; onMenu: () => void }) {
  return (
    <div className="practice">
      <div className="quiz-score">
        <span>{r.title}</span>
        <b>{r.big}</b>
        <span>{r.line}</span>
      </div>
      {r.misses.length > 0 && (
        <div>
          <div className="label" style={{ marginBottom: 6 }}>Стоит повторить</div>
          <div className="list doc-cards">
            {r.misses.map((m, i) => (
              <div className="item" key={i}>
                <b>{m.q}</b> — {m.a}
                {m.given && <small>Ваш ответ: {m.given}</small>}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="btn-row">
        <button className="btn" onClick={onMenu}>Другой режим</button>
        <button className="btn primary" onClick={onAgain}>Ещё раз</button>
      </div>
    </div>
  );
}

type ModeProps = { items: PracticeItem[]; lang: string; onDone: (r: Result) => void };
const uniq = (ms: Miss[]) => [...new Map(ms.map((m) => [m.q, m])).values()];

function Head({ left, right }: { left: string; right?: string }) {
  return (
    <div className="quiz-head">
      <span>{left}</span>
      {right && <span>{right}</span>}
    </div>
  );
}

/* ---------- Выбывание: круг по всей теме, что знаете — выбывает, что нет — идёт в следующий круг ---------- */
function Cram({ items, lang, onDone }: ModeProps) {
  const [queue, setQueue] = useState(items);
  const [later, setLater] = useState<PracticeItem[]>([]);
  const [round, setRound] = useState(1);
  const [flip, setFlip] = useState(false);
  const [missed, setMissed] = useState<Map<string, PracticeItem>>(new Map());
  const cur = queue[0];
  const know = (ok: boolean) => {
    const rest = queue.slice(1);
    const nextLater = ok ? later : [...later, cur];
    const nextMissed = ok ? missed : new Map(missed).set(cur.id, cur);
    setFlip(false);
    if (!ok) setMissed(nextMissed);
    if (rest.length) {
      setQueue(rest);
      setLater(nextLater);
    } else if (nextLater.length) {
      // the round is over: only the cards you didn't know are left, in a new order
      setQueue(shuffle(nextLater));
      setLater([]);
      setRound((r) => r + 1);
    } else {
      const first = items.length - nextMissed.size;
      onDone({
        title: "Все карточки выбыли",
        big: `${first} из ${items.length}`,
        line: round > 1 ? `знали сразу, остальные — за ${round} ${plural(round, "круг", "круга", "кругов")}` : "знали сразу",
        misses: [...nextMissed.values()].map((m) => ({ q: m.q, a: m.a })),
      });
    }
  };
  useKeys({ " ": () => setFlip((f) => !f), ArrowLeft: () => flip && know(false), ArrowRight: () => flip && know(true) });
  if (!cur) return null;
  return (
    <div className="practice">
      <Head left={`Круг ${round} · осталось ${queue.length}`} right={`На следующий круг: ${later.length}`} />
      <button className="p-card" onClick={() => setFlip((f) => !f)} aria-label={flip ? "Скрыть ответ" : "Показать ответ"}>
        <span className={`p-word ${isLong(cur.q, 40) ? "long" : ""}`}>{cur.q}</span>
        {flip ? (
          <>
            <span className={`p-answer ${isLong(cur.a, 90) ? "long" : ""}`}>{cur.a}</span>
            {cur.example && <span className="p-ex">{cur.example}</span>}
          </>
        ) : (
          <span className="p-hint">Нажмите, чтобы увидеть ответ</span>
        )}
      </button>
      {flip ? (
        <div className="btn-row">
          <button className="btn" onClick={() => know(false)}>Не вспомнил</button>
          <button className="btn primary" onClick={() => know(true)}>Вспомнил</button>
        </div>
      ) : (
        <div className="btn-row">
          <button className="btn with-icon" onClick={() => playWord(cur.q, cur.lang ?? lang, cur.audioUrl)}><IconSpeak /> Произнести</button>
          <button className="btn primary" onClick={() => setFlip(true)}>Показать ответ</button>
        </div>
      )}
    </div>
  );
}

/* ---------- Заучивание ---------- */
function Learn({ items, onDone }: ModeProps) {
  const [queue, setQueue] = useState<LearnCard[]>(() => items.map((item) => ({ item, step: "choice" as const })));
  const [done, setDone] = useState(0);
  const [misses, setMisses] = useState<Miss[]>([]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [given, setGiven] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [checking, setChecking] = useState(false);
  const [meaning, setMeaning] = useState<Meaning | null>(null);
  const ai = useMeaningCheck();
  const input = useRef<HTMLInputElement>(null);
  const cur = queue[0];
  const pool = useMemo(() => items.map((i) => i.a), [items]);
  const options = useMemo(() => (cur ? shuffle([cur.item.a, ...optionsFor(cur.item, pool, 3)]) : []), [cur, pool]);
  useEffect(() => {
    if (cur?.step === "type") input.current?.focus({ preventScroll: true });
  }, [cur]);
  if (!cur) return null;

  const right = cur.step === "choice" ? chosen !== null && options[chosen] === cur.item.a : verdict !== null && verdict !== "wrong";
  const answered = cur.step === "choice" ? chosen !== null : verdict !== null;
  const next = () => {
    const r = learnAnswer(queue, right);
    const nextDone = done + (r.done ? 1 : 0);
    const nextMisses = right ? misses : [...misses, { q: cur.item.q, a: cur.item.a, given: cur.step === "type" ? given : chosen !== null ? options[chosen] : undefined }];
    setMisses(nextMisses);
    setDone(nextDone);
    setChosen(null);
    setGiven("");
    setVerdict(null);
    setMeaning(null);
    if (!r.queue.length) onDone({ title: "Выучено", big: `${items.length}`, line: `${plural(items.length, "карточка", "карточки", "карточек")} · ошибок ${nextMisses.length}`, misses: uniq(nextMisses) });
    else setQueue(r.queue);
  };

  return (
    <div className="practice">
      <Head left={`Выучено ${done} из ${items.length}`} right={cur.step === "choice" ? "Выберите ответ" : "Напишите ответ"} />
      <div className="progress"><i style={{ width: `${(done / items.length) * 100}%` }} /></div>
      <p className="p-prompt">{cur.item.q}</p>
      {cur.step === "choice" ? (
        <div className="quiz-opts">
          {options.map((o, k) => {
            const st = chosen === null ? "" : o === cur.item.a ? "right" : k === chosen ? "wrong" : "";
            return (
              <button key={k} className={`quiz-opt ${st}`} disabled={chosen !== null} onClick={() => setChosen(k)}>
                {st && <span className="mark">{st === "right" ? "верно" : "ваш ответ"}</span>}
                {o}
              </button>
            );
          })}
        </div>
      ) : (
        <form
          className="type-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (checking) return;
            if (verdict) return next();
            if (!given.trim()) return;
            let v = checkAnswer(given, cur.item.a);
            if (v === "wrong" && ai.on) {
              setChecking(true);
              const m = await ai.check(cur.item.q, cur.item.a, given);
              setChecking(false);
              setMeaning(m);
              if (m?.ok) v = "right";
            }
            setVerdict(v);
          }}
        >
          <input ref={input} value={given} onChange={(e) => setGiven(e.target.value)} readOnly={!!verdict || checking} placeholder="Ваш ответ" aria-label="Ваш ответ" autoComplete="off" autoCapitalize="off" spellCheck={false} />
          <button className="btn" disabled={checking}>{checking ? "Проверяю…" : verdict ? "Дальше" : "Проверить"}</button>
        </form>
      )}
      {answered && (
        <>
          <p className={`p-verdict ${right ? "good" : "again"}`}>
            {right ? (meaning?.ok ? `Верно по смыслу. Ожидалось: ${cur.item.a}` : verdict === "close" ? "Верно, с небольшой опечаткой" : "Верно") : `Неверно. Правильно: ${cur.item.a}`}
          </p>
          {meaning?.why && cur.step === "type" && <p className="type-why" style={{ textAlign: "center", margin: 0 }}>{meaning.why}</p>}
          {cur.step === "choice" && <button className="btn primary" onClick={next}>Дальше</button>}
        </>
      )}
      {cur.step === "type" && !verdict && !checking && (
        <button className="link-btn" style={{ justifySelf: "center" }} onClick={() => setVerdict("wrong")}>Не знаю, показать ответ</button>
      )}
    </div>
  );
}

/* ---------- Подбор пар ---------- */
interface Tile { key: string; id: string; text: string; side: "q" | "a" }
function Pairs({ items, onDone }: ModeProps) {
  const rounds = useMemo(() => pairRounds(items, 6), [items]);
  const [r, setR] = useState(0);
  const tilesOf = (k: number): Tile[] => shuffle(rounds[k].flatMap((it) => [{ key: `${it.id}q`, id: it.id, text: it.q, side: "q" as const }, { key: `${it.id}a`, id: it.id, text: it.a, side: "a" as const }]));
  const [tiles, setTiles] = useState<Tile[]>(() => tilesOf(0));
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [pick, setPick] = useState<Tile | null>(null);
  const [bad, setBad] = useState<string[]>([]);
  const [mistakes, setMistakes] = useState(0);
  const [misses, setMisses] = useState<Map<string, Miss>>(new Map());
  const started = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);
  const secs = Math.floor((now - started.current) / 1000);

  const tap = (t: Tile) => {
    if (gone.has(t.key) || bad.length) return;
    if (!pick || pick.key === t.key) return setPick(pick?.key === t.key ? null : t);
    if (pick.id === t.id && pick.side !== t.side) {
      const g = new Set(gone).add(pick.key).add(t.key);
      setGone(g);
      setPick(null);
      if (g.size === tiles.length) {
        if (r + 1 < rounds.length) {
          setR(r + 1);
          setTiles(tilesOf(r + 1));
          setGone(new Set());
        } else {
          const total = Math.round((Date.now() - started.current) / 1000);
          onDone({ title: "Все пары собраны", big: clock(total), line: `${items.length} ${plural(items.length, "пара", "пары", "пар")} · ошибок ${mistakes}`, misses: [...misses.values()] });
        }
      }
    } else {
      setBad([pick.key, t.key]);
      setMistakes((m) => m + 1);
      const it = items.find((i) => i.id === pick.id);
      if (it) setMisses((m) => new Map(m).set(it.id, { q: it.q, a: it.a }));
      window.setTimeout(() => {
        setBad([]);
        setPick(null);
      }, 600);
    }
  };

  return (
    <div className="practice">
      <Head left={rounds.length > 1 ? `Раунд ${r + 1} из ${rounds.length}` : "Соедините пары"} right={`${clock(secs)} · ошибок ${mistakes}`} />
      <div className="pairs">
        {tiles.map((t) => (
          <button
            key={t.key}
            className={`pair-tile ${t.side} ${pick?.key === t.key ? "on" : ""} ${bad.includes(t.key) ? "bad" : ""} ${gone.has(t.key) ? "gone" : ""}`}
            disabled={gone.has(t.key)}
            onClick={() => tap(t)}
          >
            {t.text}
          </button>
        ))}
      </div>
    </div>
  );
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/* ---------- Верно или нет ---------- */
function TrueFalseMode({ items, onDone }: ModeProps) {
  const round = useMemo(() => trueFalseRound(items, items.length), [items]);
  const [i, setI] = useState(0);
  const [said, setSaid] = useState<boolean | null>(null);
  const [right, setRight] = useState(0);
  const [misses, setMisses] = useState<Miss[]>([]);
  const cur = round[i];
  const finish = (rightN: number, ms: Miss[]) =>
    onDone({ title: "Готово", big: `${Math.round((rightN / round.length) * 100)}%`, line: `верно ${rightN} из ${round.length}`, misses: ms });
  const next = (rightN = right, ms = misses) => {
    setSaid(null);
    if (i + 1 >= round.length) finish(rightN, ms);
    else setI(i + 1);
  };
  const answer = (yes: boolean) => {
    if (said !== null) return;
    setSaid(yes);
    const ok = yes === cur.correct;
    const rightN = right + (ok ? 1 : 0);
    const ms = ok ? misses : [...misses, { q: cur.q, a: cur.right }];
    setRight(rightN);
    setMisses(ms);
    // a right answer moves on by itself; after a mistake the person reads the correct pair first
    if (ok) window.setTimeout(() => next(rightN, ms), 650);
  };
  useKeys({ ArrowLeft: () => answer(false), ArrowRight: () => answer(true), Enter: () => said !== null && said !== cur.correct && next() });
  if (!cur) return null;
  const ok = said !== null && said === cur.correct;
  return (
    <div className="practice">
      <Head left={`${i + 1} из ${round.length}`} right={`Верно: ${right}`} />
      <div className={`p-card static ${said === null ? "" : ok ? "good" : "again"}`}>
        <span className="p-word">{cur.q}</span>
        <span className="p-eq">=</span>
        <span className="p-answer">{cur.shown}</span>
      </div>
      {said !== null && !ok && (
        <p className="p-verdict again">{cur.correct ? "Это правильный перевод." : `Неверно. Правильно: ${cur.right}`}</p>
      )}
      {said !== null && !ok ? (
        <button className="btn primary" onClick={() => next()}>Дальше</button>
      ) : (
        <div className="btn-row">
          <button className="btn" disabled={said !== null} onClick={() => answer(false)}>Неверно</button>
          <button className="btn primary" disabled={said !== null} onClick={() => answer(true)}>Верно</button>
        </div>
      )}
    </div>
  );
}

/* ---------- Диктант ---------- */
function Dictation({ items, lang, onDone }: ModeProps) {
  const [i, setI] = useState(0);
  const [given, setGiven] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [right, setRight] = useState(0);
  const [misses, setMisses] = useState<Miss[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const cur = items[i];
  useEffect(() => {
    if (!cur) return;
    playWord(cur.q, lang, cur.audioUrl);
    input.current?.focus({ preventScroll: true });
  }, [cur, lang]);
  if (!cur) return null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (verdict) {
      setVerdict(null);
      setGiven("");
      if (i + 1 >= items.length) onDone({ title: "Диктант написан", big: `${right} из ${items.length}`, line: "написано верно", misses });
      else setI(i + 1);
      return;
    }
    const v = checkAnswer(given, cur.q);
    setVerdict(v);
    if (v === "wrong") setMisses((m) => [...m, { q: cur.q, a: cur.a, given }]);
    else setRight((n) => n + 1);
  };
  return (
    <div className="practice">
      <Head left={`${i + 1} из ${items.length}`} right={`Верно: ${right}`} />
      <div className="p-card static">
        <button type="button" className="p-play" onClick={() => playWord(cur.q, lang, cur.audioUrl)} aria-label="Послушать ещё раз">
          <IconSpeak width={28} height={28} />
        </button>
        <span className="p-hint">{verdict ? cur.a : "Нажмите, чтобы послушать ещё раз"}</span>
        {verdict && <span className="p-word">{cur.q}</span>}
      </div>
      <form className="type-form" onSubmit={submit}>
        <input ref={input} value={given} onChange={(e) => setGiven(e.target.value)} readOnly={!!verdict} placeholder="Напишите, что услышали" aria-label="Что вы услышали" autoComplete="off" autoCapitalize="off" spellCheck={false} />
        <button className="btn">{verdict ? "Дальше" : "Проверить"}</button>
      </form>
      {verdict && <p className={`p-verdict ${verdict === "wrong" ? "again" : "good"}`}>{verdict === "right" ? "Верно" : verdict === "close" ? "Верно, с небольшой опечаткой" : "Неверно"}</p>}
      {!verdict && <button className="link-btn" style={{ justifySelf: "center" }} onClick={() => { setVerdict("wrong"); setMisses((m) => [...m, { q: cur.q, a: cur.a }]); }}>Не знаю, показать слово</button>}
    </div>
  );
}

/* ---------- Собери слово ---------- */
function Build({ items, onDone }: ModeProps) {
  const [i, setI] = useState(0);
  const cur = items[i];
  const letters = useMemo(() => (cur ? scramble(cur.q) : []), [cur]);
  const [used, setUsed] = useState<number[]>([]);
  const [state, setState] = useState<"" | "right" | "wrong" | "shown">("");
  const [failed, setFailed] = useState(false);
  const [right, setRight] = useState(0);
  const [misses, setMisses] = useState<Miss[]>([]);
  const target = cur ? [...cur.q.trim()].filter((c) => c !== " ") : [];
  const built = used.map((k) => letters[k]);

  useEffect(() => {
    if (!cur || state || built.length !== target.length) return;
    const ok = built.join("").toLowerCase() === target.join("").toLowerCase();
    setState(ok ? "right" : "wrong");
    if (ok && !failed) setRight((n) => n + 1);
    if (!ok) setFailed(true);
  }, [built.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cur) return null;

  const next = () => {
    const ms = failed || state === "shown" ? [...misses, { q: cur.q, a: cur.a }] : misses;
    setMisses(ms);
    setUsed([]);
    setState("");
    setFailed(false);
    if (i + 1 >= items.length) onDone({ title: "Слова собраны", big: `${right} из ${items.length}`, line: "собрано с первой попытки", misses: ms });
    else setI(i + 1);
  };
  // show the answer with the word's own spaces
  const shown = [...cur.q.trim()];
  let k = 0;
  return (
    <div className="practice">
      <Head left={`${i + 1} из ${items.length}`} right={`Верно: ${right}`} />
      <p className="p-prompt">{cur.a}</p>
      <div className={`slots ${state}`} aria-label="Собранное слово">
        {shown.map((ch, idx) => {
          if (ch === " ") return <span key={idx} className="gap" />;
          const pos = k++;
          const letter = state === "shown" ? ch : built[pos];
          return (
            <button key={idx} className="slot" disabled={!!state || pos >= built.length} onClick={() => setUsed((u) => u.slice(0, pos))} aria-label={letter ? `Убрать «${letter}»` : "Пусто"}>
              {letter ?? ""}
            </button>
          );
        })}
      </div>
      <div className="letters">
        {letters.map((ch, idx) => (
          <button key={idx} className="letter" disabled={used.includes(idx) || !!state} onClick={() => setUsed((u) => (u.includes(idx) ? u : [...u, idx]))}>{ch}</button>
        ))}
      </div>
      {state === "right" && <><p className="p-verdict good">Верно</p><button className="btn primary" onClick={next}>Дальше</button></>}
      {state === "wrong" && (
        <>
          <p className="p-verdict again">Не то слово</p>
          <div className="btn-row">
            <button className="btn" onClick={() => setState("shown")}>Показать ответ</button>
            <button className="btn primary" onClick={() => { setUsed([]); setState(""); }}>Собрать заново</button>
          </div>
        </>
      )}
      {state === "shown" && <button className="btn primary" onClick={next}>Дальше</button>}
      {!state && (
        <div className="btn-row">
          <button className="btn" disabled={!used.length} onClick={() => setUsed((u) => u.slice(0, -1))}>Стереть букву</button>
          <button className="btn" onClick={() => setState("shown")}>Показать ответ</button>
        </div>
      )}
    </div>
  );
}

/** Keyboard shortcuts on a computer while a mode is open (ignored while typing in a field). */
function useKeys(map: Record<string, () => void>) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea, select")) return;
      const fn = ref.current[e.key];
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}
