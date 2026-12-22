import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { cardSentences, formatInterval, groupSynonyms, inLang, translated, mixedQueue, pickSession, preview, shuffle, shuffleQueue, startOfDay, wrongList, type Card, type Deck, type Grade } from "@kaytadan/core";
import { answer, db, undoAnswer, type AnswerUndo } from "../lib/db";
import { decksInScope, grouped, groupScope, scopeGroup } from "../lib/groups";
import { isLong, playWord, plural, useUi } from "../lib/ui";
import { IconBack, IconChevronDown, IconEdit, IconSettings, IconSpeak, IconUndo } from "../components/Icons";
import { SessionSheet } from "../components/SessionSheet";
import { Sheet } from "../components/Sheet";
import { ChoiceCard } from "./ChoiceCard";
import { TypeCard, typePair } from "./TypeCard";
import { mediaUrl } from "../lib/media";
import { useUsage } from "../lib/usage";
import { Sentences } from "../components/Sentences";
import { SourceButton } from "../components/Source";

/** Resolves a card picture ("media:<hash>") to a displayable URL. */
function CardImage({ refId }: { refId: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let alive = true;
    mediaUrl(refId).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [refId]);
  return url ? <img className="card-img" src={url} alt="" /> : null;
}

const GRADES = [
  { k: "again", n: "Снова", dir: "←" },
  { k: "hard", n: "Трудно", dir: "↓" },
  { k: "good", n: "Хорошо", dir: "→" },
  { k: "easy", n: "Легко", dir: "↑" },
] as const;
const STATE_LABEL = { new: "Новое слово", learn: "Изучается", rev: "Повторение" } as const;
const SUBJECT_LABEL = { new: "Новая карточка", learn: "Изучается", rev: "Повторение" } as const;
const HINT_KEY = "kaytadan-hint";
const MODE_KEY = "kaytadan-mode";
/** how questions with their own options are answered: as a test unless chosen otherwise */
const TEST_MODE_KEY = "kaytadan-test-mode";
type Mode = "test" | "cards" | "type";
const MODES: [Mode, string][] = [["test", "Тест"], ["cards", "Карточки"], ["type", "Письменно"]];

interface Props {
  /** a topic's id, or "all": one session over every topic */
  scope: string;
  decks: Deck[];
  onScope: (scope: string) => void;
  onBack: () => void;
  onEdit: (card: Card) => void;
  onAdd: () => void;
  /** open the practice modes; "cram" goes straight to "Выбывание" */
  onPractice: (mode?: "cram") => void;
  /** show the paragraph of the material the card was made from */
  onSource: (card: Card) => void;
}

export function Study({ scope, decks, onScope, onBack, onEdit, onAdd, onPractice, onSource }: Props) {
  const { prefs, haptic } = useUi();
  const [now, setNow] = useState(() => Date.now());
  const [undos, setUndos] = useState<AnswerUndo[]>([]);
  const [hint, setHint] = useState(() => {
    try {
      return localStorage.getItem(HINT_KEY) !== "1";
    } catch {
      return true;
    }
  });
  const [mode, setModeState] = useState<Mode>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === "type" ? "type" : "cards";
    } catch {
      return "cards";
    }
  });
  const [testMode, setTestMode] = useState<Mode>(() => {
    try {
      const v = localStorage.getItem(TEST_MODE_KEY);
      return v === "cards" || v === "type" ? v : "test";
    } catch {
      return "test";
    }
  });
  const setMode = (m: Mode) => {
    (options ? setTestMode : setModeState)(m);
    try {
      localStorage.setItem(options ? TEST_MODE_KEY : MODE_KEY, m);
    } catch {
      /* ignore */
    }
  };
  const [settings, setSettings] = useState(false);
  const [round, setRound] = useState(() => Math.random());
  // "Пройти ещё раз": the topic once more outside the schedule; answers here don't change it
  const [pass, setPass] = useState<Pass | null>(null);
  const [passBack, setPassBack] = useState<Pass[]>([]);
  const [passTurn, setPassTurn] = useState(0);
  const session = useRef<{ key: string; ids: string[] } | null>(null);
  // the card on screen ("id:reps") stays until it is answered, even if the queue is reordered meanwhile
  const pin = useRef<string | null>(null);
  // after "undo" the card brought back is shown as soon as the database gives it back
  const prefer = useRef<string | null>(null);
  const all = scope === "all";
  const group = scopeGroup(scope);
  const inScope = decksInScope(scope, decks);
  const scopeKey = inScope.map((d) => d.id).join(",");
  const dayStart = startOfDay(now);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    setUndos([]);
    setPass(null);
  }, [scope]);

  const cards = useLiveQuery(() => db.cards.where("deckId").anyOf(scopeKey.split(",")).toArray(), [scopeKey]);
  const today = useLiveQuery(() => {
    const ids = new Set(scopeKey.split(","));
    return db.reviews.where("at").aboveOrEqual(dayStart).filter((r) => ids.has(r.deckId) && !r.deleted).toArray();
  }, [scopeKey, dayStart]);

  // the topic was deleted or archived while it was open; one that was just created may need a moment to appear
  const gone = !inScope.length;
  useEffect(() => {
    if (!gone) return;
    const t = window.setTimeout(onBack, 800);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);
  const topics = cards && today && !gone
    ? inScope.map((d) => ({
        cards: cards.filter((c) => c.deckId === d.id),
        newDone: today.filter((r) => r.deckId === d.id && r.state === "new").length,
        exam: d.exam,
      }))
    : [];
  // a session of a chosen size keeps the cards it started with until they are done; "round" also is the seed of the mixing
  const size = prefs.sessionSize;
  const seed = prefs.shuffle ? round : undefined;
  const sessionKey = `${scopeKey}|${size}|${seed ?? ""}|${round}`;
  if (size > 0 && session.current?.key !== sessionKey) {
    const ids = pickSession(mixedQueue(topics, now, Infinity), size, seed).map((c) => c.id);
    session.current = ids.length ? { key: sessionKey, ids } : null;
  }
  const picked = size > 0 ? (session.current?.ids ?? []) : null;
  const planned = mixedQueue(topics, now, size ? Infinity : prefs.dailyNew, picked ? new Set(picked) : undefined);
  const ordered = seed === undefined ? planned : shuffleQueue(planned, seed);
  const queue = prefs.synonyms ? groupSynonyms(ordered) : ordered;
  useUsage(queue, inScope);
  if (gone) return null;
  // the queue is rebuilt every 15 s and on every database change (sync, dictionary data, a card coming back
  // after "again"), so its first card may change while you are typing; keep showing the open one
  const keyOf = (c: Card) => `${c.id}:${c.reps}`;
  const byId = new Map((cards ?? []).map((c) => [c.id, c]));
  const passQueue = pass ? pass.ids.map((id) => byId.get(id)).filter((c): c is Card => !!c && !c.deleted) : null;
  const current = passQueue ? passQueue[0] : (queue.find((c) => keyOf(c) === prefer.current) ?? queue.find((c) => keyOf(c) === pin.current) ?? queue[0]);
  if (!passQueue) {
    if (current && keyOf(current) === prefer.current) prefer.current = null;
    pin.current = current ? keyOf(current) : null;
  }
  const shownQueue = passQueue ?? queue;
  // a course card is shown in the chosen language; answers still go to the card itself
  const shown = current && inLang(current, prefs.courseLang);
  const course = !!cards?.some((c) => !c.deleted && translated(c));
  const deck = inScope.find((d) => d.id === current?.deckId) ?? inScope[0];
  // a course card in Russian is read with a Russian voice
  const lang = shown !== current ? "ru-RU" : (deck.lang ?? prefs.speechLang);
  const counts = { new: 0, learn: 0, rev: 0 };
  shownQueue.forEach((c) => counts[c.state]++);
  // in a session of a chosen size only its own cards count; in a repeat, the cards of the repeat
  const doneToday = pass && passQueue ? pass.total - passQueue.length : picked ? picked.length - queue.length : (today?.length ?? 0);
  const progress = doneToday + shownQueue.length ? doneToday / (doneToday + shownQueue.length) : 0;
  const subject = deck.kind === "subject";
  const labels = subject ? SUBJECT_LABEL : STATE_LABEL;
  // in a mixed session the card says which topic it is from
  const stateLabel = current ? `${pass ? "Повтор" : labels[current.state]}${inScope.length > 1 ? ` · ${deck.name}` : ""}` : "";
  // a card without an answer cannot be checked: it is shown as a normal flash card
  const options = !!current?.translation?.trim() && wrongList(current.wrong).length > 0;
  const way = options ? testMode : mode;
  const typing = way === "type" && !!current && !!typePair(current, prefs.reverse).expect;

  const undo = async (u?: AnswerUndo) => {
    if (pass) {
      const prev = passBack[passBack.length - 1];
      if (!prev) return;
      setPass(prev);
      setPassBack((b) => b.slice(0, -1));
      setPassTurn((t) => t + 1);
      haptic(8);
      return;
    }
    const target = u ?? undos[undos.length - 1];
    if (!target) return;
    // the card brought back is shown, not the one that was open
    prefer.current = keyOf(target.before);
    await undoAnswer(target);
    setUndos((s) => s.filter((x) => x !== target));
    setNow(Date.now());
    haptic(8);
  };
  const onAnswer = async (card: Card, g: Grade) => {
    if (pass) {
      // "Снова" brings the card back at the end of this repeat, any other grade takes it out
      const rest = pass.ids.filter((id) => id !== card.id);
      setPassBack((b) => [...b, pass]);
      setPass({ ...pass, ids: g === 0 ? [...rest, card.id] : rest, missed: g === 0 && !pass.missed.includes(card.id) ? [...pass.missed, card.id] : pass.missed });
      setPassTurn((t) => t + 1);
      return;
    }
    pin.current = null;
    prefer.current = null;
    const u = await answer(card, g, prefs.algorithm);
    setUndos((s) => [...s, u]);
    setNow(Date.now());
    // no toast after an answer: the undo button in the header (and Ctrl+Z) does the same without covering the input
  };
  // the cards already met at least once (all of them if none yet), in the order of the settings
  const startPass = () => {
    const live = (cards ?? []).filter((c) => !c.deleted);
    const met = live.filter((c) => c.state !== "new");
    let list = met.length ? met : live;
    list = prefs.shuffle ? shuffle(list) : [...list].sort((a, b) => a.createdAt - b.createdAt);
    if (size > 0) list = list.slice(0, size);
    if (prefs.synonyms) list = groupSynonyms(list);
    if (!list.length) return;
    setPass({ ids: list.map((c) => c.id), total: list.length, missed: [] });
    setPassBack([]);
    setPassTurn((t) => t + 1);
  };
  // the "how to study" guide opens by itself only on the first visit; "?" brings it back
  const closeHint = () => {
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      /* ignore */
    }
    setHint(false);
  };

  return (
    <div className="study">
      <div className="study-top">
        <button className="icon-btn" onClick={onBack} aria-label="Назад" title="Назад">
          <IconBack />
        </button>
        <div className="t">
          {/* the visible name is cut with "…" when long; the invisible list on top of it lets you pick another deck */}
          <label className="deck-pick">
            <span className="name">{all ? "Все темы" : (group ?? deck.name)}</span>
            <IconChevronDown />
          <select value={scope} onChange={(e) => onScope(e.target.value)} aria-label="Что учить">
            <option value="all">Все темы</option>
            {grouped(decks.map((deck) => ({ deck }))).map((g) =>
              g.name ? (
                <optgroup key={`g:${g.name}`} label={g.name}>
                  <option value={groupScope(g.name)}>{g.name}: все темы</option>
                  {g.items.map(({ deck: d }) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </optgroup>
              ) : (
                <option key={g.items[0].deck.id} value={g.items[0].deck.id}>{g.items[0].deck.name}</option>
              ),
            )}
          </select>
          </label>
          <span className="num">{pass ? `Повтор: ${doneToday} из ${pass.total}` : current ? `Сделано ${doneToday} из ${doneToday + queue.length}` : picked?.length ? `Сделано ${picked.length} из ${picked.length}` : "На сегодня всё"}</span>
        </div>
        <div className="acts">
          <button className="icon-btn" onClick={() => undo()} disabled={pass ? !passBack.length : !undos.length} aria-label="Отменить последнюю оценку" title="Отменить (Ctrl+Z)">
            <IconUndo />
          </button>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label="Настройки занятия" title="Настройки занятия">
            <IconSettings />
          </button>
        </div>
      </div>
      <div className="counts">
        {(["new", "learn", "rev"] as const).map((s) => (
          <span key={s} className={`count ${current?.state === s ? "on" : ""}`}>
            <i className={`dot ${s}`} />
            <b className="num">{counts[s]}</b>
            {s === "new" ? plural(counts.new, "новое", "новых", "новых") : s === "learn" ? "изучается" : "повторить"}
          </span>
        ))}
      </div>
      <div className="progress" role="progressbar" aria-label="Прогресс за сегодня" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${progress * 100}%` }} />
      </div>
      <div className="seg study-mode" role="group" aria-label="Как отвечать" style={{ ["--n" as string]: options ? 3 : 2 }}>
        {MODES.filter(([m]) => m !== "test" || options).map(([m, name]) => (
          <button key={m} aria-pressed={way === m} onClick={() => setMode(m)}>{name}</button>
        ))}
      </div>

      {current && way === "test" ? (
        <ChoiceCard
          key={pass ? `${current.id}:p${passTurn}` : current.id + ":" + current.reps}
          card={shown!}
          free={!!pass}
          stateLabel={stateLabel}
          onAnswer={(g) => onAnswer(current, g)}
          onEdit={() => onEdit(current)}
          onSource={() => onSource(current)}
        />
      ) : current && typing ? (
        <TypeCard
          key={pass ? `${current.id}:p${passTurn}` : current.id + ":" + current.reps}
          card={shown!}
          lang={lang}
          reverse={prefs.reverse}
          free={!!pass}
          subject={subject}
          stateLabel={stateLabel}
          onAnswer={(g) => onAnswer(current, g)}
          onEdit={() => onEdit(current)}
          onSource={() => onSource(current)}
        />
      ) : current ? (
        <StudyCard
          key={pass ? `${current.id}:p${passTurn}` : current.id + ":" + current.reps}
          card={shown!}
          free={!!pass}
          ghosts={Math.min(2, shownQueue.length - 1)}
          lang={lang}
          reverse={prefs.reverse}
          autoAudio={prefs.autoAudio}
          subject={subject}
          stateLabel={stateLabel}
          onAnswer={(g) => onAnswer(current, g)}
          onUndo={() => undo()}
          onEdit={() => onEdit(current)}
          onSource={() => onSource(current)}
        />
      ) : pass ? (
        <PassDone total={pass.total} missed={pass.missed.length} onAgain={startPass} onBack={() => setPass(null)} />
      ) : picked?.length ? (
        <SessionDone size={picked.length} next={Math.min(size, mixedQueue(topics, now, Infinity).length)} onNext={() => setRound(Math.random())} onRepeat={startPass} onBack={onBack} />
      ) : cards && today ? (
        <Finished cards={cards} today={today.length} correct={today.filter((r) => r.grade > 0).length} now={now} all={all} onAdd={onAdd} onBack={onBack} onPractice={onPractice} onRepeat={startPass} onMore={size === 0 ? () => setSettings(true) : undefined} />
      ) : (
        <div className="deckarea" />
      )}
      <SessionSheet course={course} open={settings} onClose={() => setSettings(false)} onHelp={() => { setSettings(false); setHint(true); }} />
      <Sheet open={hint} title="Как учиться" onClose={closeHint}>
        <ol className="intro">
          <li><b>Нажмите на карточку</b>, чтобы увидеть перевод или ответ. Нажмите ещё раз, чтобы вернуться.</li>
          <li><b>«Письменно»</b> (переключатель над карточкой): напечатайте ответ, приложение само проверит и поставит оценку.</li>
          <li>
            <b>Оцените, насколько легко вспомнили:</b> кнопками под карточкой или смахиванием.
            <span className="intro-dirs">
              <span><i className="again">←</i> Снова</span>
              <span><i className="hard">↓</i> Трудно</span>
              <span><i className="good">→</i> Хорошо</span>
              <span><i className="easy">↑</i> Легко</span>
            </span>
          </li>
          <li><b>Под каждой оценкой написано</b>, через сколько карточка появится снова. Чем легче, тем позже.</li>
          <li>На компьютере: <b>пробел</b> переворачивает, <b>стрелки</b> или <b>1–4</b> ставят оценку, <b>Ctrl+Z</b> отменяет.</li>
        </ol>
        <button className="btn primary" style={{ minHeight: 50 }} onClick={closeHint}>Понятно</button>
      </Sheet>
    </div>
  );
}

/** The chosen number of cards is done: take as many again or stop. */
interface Pass {
  /** cards still to go, the one shown first */
  ids: string[];
  total: number;
  /** cards answered "Снова" at least once */
  missed: string[];
}

/** A repeat outside the schedule is over. */
function PassDone({ total, missed, onAgain, onBack }: { total: number; missed: number; onAgain: () => void; onBack: () => void }) {
  return (
    <div className="deckarea">
      <div className="empty-state">
        <h3>Повтор пройден</h3>
        <p>{total} {plural(total, "карточка", "карточки", "карточек")}, с первого раза — {total - missed}. Расписание повторений не изменилось.</p>
        <button className="btn primary" onClick={onBack}>Готово</button>
        <button className="btn" onClick={onAgain}>Пройти ещё раз</button>
      </div>
    </div>
  );
}

function SessionDone({ size, next, onNext, onRepeat, onBack }: { size: number; next: number; onNext: () => void; onRepeat: () => void; onBack: () => void }) {
  return (
    <div className="deckarea">
      <div className="empty-state">
        <h3>Занятие пройдено</h3>
        <p>{size} {plural(size, "карточка", "карточки", "карточек")} готово.{next ? " Можно продолжить или отдохнуть." : " Больше на сегодня карточек нет."}</p>
        {next > 0 && <button className="btn primary" onClick={onNext}>Ещё {next} {plural(next, "карточка", "карточки", "карточек")}</button>}
        <button className={`btn ${next ? "" : "primary"}`} onClick={onBack}>Закончить</button>
        {!next && <button className="btn" onClick={onRepeat}>Пройти ещё раз</button>}
      </div>
    </div>
  );
}

function Finished({ cards, today, correct, now, all, onAdd, onBack, onPractice, onRepeat, onMore }: {
  cards: Card[]; today: number; correct: number; now: number; all: boolean; onAdd: () => void; onBack: () => void; onPractice: (mode?: "cram") => void; /** the topic once more, outside the schedule */ onRepeat: () => void; /** pick another number of cards than the plan has */ onMore?: () => void;
}) {
  const live = cards.filter((c) => !c.deleted);
  const learning = live.filter((c) => c.state === "learn").sort((a, b) => a.due - b.due);
  const soon = learning[0];
  const tomorrow = live.filter((c) => c.state === "rev" && c.due < startOfDay(now) + 2 * 86_400_000).length;
  const fresh = live.filter((c) => c.state === "new").length;
  return (
    <div className="deckarea">
      <div className="empty-state">
        <h3>{today ? "На сегодня всё" : live.length ? "Пока нечего повторять" : "Карточек пока нет"}</h3>
        <p>
          {soon
            ? `${learning.length} ${plural(learning.length, "карточка", "карточки", "карточек")} в изучении, следующая — через ${formatInterval((soon.due - now) / 60000)}.`
            : tomorrow
              ? `Завтра ${tomorrow} ${plural(tomorrow, "карточка", "карточки", "карточек")} на повторение.`
              : fresh
                ? `В запасе ${fresh} ${plural(fresh, "новая карточка", "новые карточки", "новых карточек")} — лимит на сегодня исчерпан.`
                : live.length
                  ? "Карточки вернутся по расписанию, когда придёт время их повторить."
                  : "Загрузите файл, вставьте текст или впишите карточки сами."}
        </p>
        {today > 0 && (
          <div className="sum">
            <div><b className="num">{today}</b><span>{plural(today, "ответ", "ответа", "ответов")} сегодня</span></div>
            <div><b className="num">{Math.round((correct / today) * 100)}%</b><span>вспомнили</span></div>
          </div>
        )}
        {!live.length ? (
          <button className="btn primary" onClick={onAdd}>Добавить материал</button>
        ) : (
          <>
            <button className="btn primary" onClick={onBack}>Готово</button>
            <button className="btn" onClick={onRepeat}>Пройти ещё раз</button>
            {fresh > 0 && onMore && <button className="btn" onClick={onMore}>Учить ещё</button>}
            {live.length >= 2 && (all
              ? <button className="btn" onClick={() => onPractice()}>Тренировки</button>
              : <button className="btn" onClick={() => onPractice("cram")}>Выбывание</button>)}
          </>
        )}
      </div>
    </div>
  );
}

const DIRS: Record<Grade, [number, number]> = { 0: [-1, 0], 1: [0, 1], 2: [1, 0], 3: [0, -1] };
const dirOf = (dx: number, dy: number): Grade => (Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 2 : 0) : dy < 0 ? 3 : 1);
const THRESHOLD = 110;

interface CardProps {
  card: Card;
  ghosts: number;
  lang: string;
  reverse: boolean;
  autoAudio: boolean;
  subject: boolean;
  stateLabel: string;
  onAnswer: (g: Grade) => void;
  onUndo: () => void;
  onEdit: () => void;
  onSource: () => void;
  /** a repeat outside the schedule: "Снова" brings the card back in this round, the rest drop out */
  free?: boolean;
}

function StudyCard({ card, ghosts, lang, reverse, autoAudio, subject, stateLabel, onAnswer, onUndo, onEdit, onSource, free }: CardProps) {
  const { haptic } = useUi();
  const [flipped, setFlipped] = useState(false);
  const swipeRef = useRef<HTMLDivElement>(null);
  const verdictRef = useRef<HTMLDivElement>(null);
  const flying = useRef(false);
  const drag = useRef({ x0: 0, y0: 0, dx: 0, dy: 0, active: false, armed: -1 as Grade | -1, decided: false, scroll: null as HTMLElement | null, top: 0 });
  const showTr = reverse && !!card.translation;
  // a short explanation made together with the sentences belongs to the translation; own notes stay at the end
  const aiNote = !!card.note && card.fieldSource.note === "ai";
  const { prefs } = useUi();
  // a repeat outside the schedule shows no "next in …" times, so they aren't worked out
  const intervals = free ? [0, 0, 0, 0] : preview(card, Date.now(), prefs.algorithm);

  useEffect(() => {
    if (autoAudio) playWord(card.word, lang, card.audioUrl);
  }, [card.id, autoAudio, lang, card.word, card.audioUrl]);

  const flip = () => {
    if (flying.current) return;
    setFlipped((f) => !f);
    haptic(6);
  };

  /** Shows which grade the drag will give: a small label and a colored card edge. */
  const showVerdict = (g: Grade | -1, strength: number) => {
    const v = verdictRef.current;
    const el = swipeRef.current;
    if (!v || !el) return;
    const faces = el.querySelectorAll<HTMLElement>(".face");
    if (g === -1) {
      v.style.opacity = "0";
      faces.forEach((f) => (f.style.borderColor = ""));
      return;
    }
    v.textContent = free ? GRADES[g].n : `${GRADES[g].n} · через ${formatInterval(intervals[g])}`;
    v.style.color = `var(--${GRADES[g].k})`;
    v.style.opacity = String(strength);
    faces.forEach((f) => (f.style.borderColor = strength >= 1 ? `var(--${GRADES[g].k})` : ""));
  };

  const flyOut = (g: Grade, dx?: number, dy?: number) => {
    const el = swipeRef.current;
    if (!el || flying.current) return;
    flying.current = true;
    const [vx, vy] = DIRS[g];
    const tx = dx !== undefined ? dx * 2 + vx * 260 : vx * 520;
    const ty = dy !== undefined ? dy * 2 + vy * 260 : vy * 700;
    showVerdict(g, 1);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.style.transition = reduce ? "none" : "transform .26s ease-in, opacity .26s ease-in";
    el.style.transform = `translate(${tx}px, ${ty}px) rotate(${(tx / 22).toFixed(1)}deg)`;
    el.style.opacity = "0";
    haptic(14);
    window.setTimeout(() => onAnswer(g), reduce ? 0 : 210);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || flying.current || (e.target as HTMLElement).closest("button")) return;
    drag.current = { x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, active: true, armed: -1, decided: false, scroll: null, top: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.classList.add("dragging");
    e.currentTarget.style.transition = "none";
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d.active) return;
    d.dx = e.clientX - d.x0;
    d.dy = e.clientY - d.y0;
    // an answer that doesn't fit the card: up and down scroll it, left and right still grade
    if (!d.decided && Math.hypot(d.dx, d.dy) >= 8) {
      d.decided = true;
      const mid = e.currentTarget.querySelector<HTMLElement>(`.face.${flipped ? "back" : "front"} .face-mid`);
      if (mid && Math.abs(d.dy) > Math.abs(d.dx) && mid.scrollHeight > mid.clientHeight + 4) {
        d.scroll = mid;
        d.top = mid.scrollTop;
        e.currentTarget.style.transform = "";
      }
    }
    if (d.scroll) {
      d.scroll.scrollTop = d.top - d.dy;
      return;
    }
    e.currentTarget.style.transform = `translate(${d.dx}px, ${d.dy}px) rotate(${d.dx / 22}deg)`;
    if (Math.hypot(d.dx, d.dy) < 12) return showVerdict(-1, 0);
    const g = dirOf(d.dx, d.dy);
    const strength = Math.min(1, Math.max(Math.abs(d.dx), Math.abs(d.dy)) / THRESHOLD);
    showVerdict(g, strength);
    const armed = strength >= 1 ? g : -1;
    if (armed !== d.armed) {
      d.armed = armed;
      if (armed !== -1) haptic(10);
    }
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d.active) return;
    d.active = false;
    const el = e.currentTarget;
    el.classList.remove("dragging");
    if (d.scroll) return;
    if (Math.hypot(d.dx, d.dy) < 8) {
      el.style.transform = "";
      flip();
      return;
    }
    if (d.armed !== -1) return flyOut(d.armed, d.dx, d.dy);
    el.style.transition = "transform .3s cubic-bezier(.3,1.3,.5,1)";
    el.style.transform = "";
    showVerdict(-1, 0);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".sheet.open")) return;
      const t = e.target as HTMLElement;
      if (t.closest?.("input, textarea, select")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        onUndo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "Space" || e.key === "Enter") {
        if (t.closest?.("button")) return;
        e.preventDefault();
        flip();
        return;
      }
      const map: Record<string, Grade> = { "1": 0, "2": 1, "3": 2, "4": 3, ArrowLeft: 0, ArrowDown: 1, ArrowRight: 2, ArrowUp: 3 };
      if (e.key in map) {
        e.preventDefault();
        flyOut(map[e.key]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const speakBtn = (
    <button className="icon-btn" onClick={() => playWord(card.word, lang, card.audioUrl)} aria-label="Произнести" title={card.audioUrl ? "Произнести (запись из словаря)" : "Произнести"}>
      <IconSpeak />
    </button>
  );

  return (
    <>
      <div className="deckarea">
        {ghosts > 1 && <div className="ghost g2" />}
        {ghosts > 0 && <div className="ghost g1" />}
        <div
          ref={swipeRef}
          className="swipe"
          tabIndex={0}
          role="button"
          aria-label={`Карточка «${card.word}». Нажмите, чтобы перевернуть; смахните, чтобы оценить`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div className="verdict" ref={verdictRef} aria-hidden="true" />
          <div className={`flip ${flipped ? "on" : ""}`}>
            <div className="face front" inert={flipped}>
              <div className="face-top">
                <span className="state"><i className={`dot ${card.state}`} />{stateLabel}</span>
                {speakBtn}
              </div>
              <div className="face-mid">
                {showTr ? (
                  <div className={`tr ${isLong(card.translation, 90) ? "long" : ""}`}>{card.translation}</div>
                ) : (
                  <>
                    <div className={`word ${isLong(card.word, 40) ? "long" : ""}`}>{card.word}</div>
                    {card.ipa && <div className="ipa">{card.ipa}</div>}
                  </>
                )}
              </div>
              <span className="face-hint">Нажмите, чтобы перевернуть</span>
            </div>
            <div className="face back" inert={!flipped}>
              <div className="face-top">
                <span className="pos">{card.pos ?? ""}</span>
                <span className="r">
                  <button className="icon-btn" onClick={onEdit} aria-label="Изменить карточку" title="Изменить">
                    <IconEdit />
                  </button>
                  {speakBtn}
                </span>
              </div>
              <div className="face-mid">
                {showTr ? <div className={`word ${isLong(card.word, 40) ? "long" : ""}`}>{card.word}</div> : <div className="word-sm">{card.word}</div>}
                {showTr && card.ipa && <div className="ipa">{card.ipa}</div>}
                {!showTr && (
                  <div className={`tr ${!card.translation ? "empty" : isLong(card.translation, 90) ? "long" : ""}`}>{card.translation ?? (subject ? "Ответа пока нет" : "Перевода пока нет")}</div>
                )}
                {aiNote && <p className="gist">{card.note}</p>}
                {card.image && <CardImage refId={card.image} />}
                {card.falseFriend && <span className="ff">{card.falseFriend}</span>}
                <Sentences card={card} />
                {card.note && !aiNote && <p className="ex" style={{ fontStyle: "normal" }}>{card.note}</p>}
                <SourceButton card={card} onClick={onSource} />
              </div>
              <span className="face-hint">{card.translation ? "" : subject ? "Добавьте ответ через «Изменить»" : "Добавьте перевод через «Изменить»"}</span>
            </div>
          </div>
        </div>
      </div>
      {/* read aloud by screen readers when the card turns over */}
      <div className="sr-only" aria-live="polite">
        {flipped ? `Ответ: ${showTr ? card.word : (card.translation ?? "перевода нет")}${cardSentences(card).map((p) => `. ${p.s}${p.t ? ` — ${p.t}` : ""}`).join("")}` : ""}
      </div>
      <div className="grades">
        {GRADES.map((x, i) => (
          <button key={x.k} className={`btn ${x.k}`} onClick={() => flyOut(i as Grade)} aria-label={free ? `${x.n}: ${i ? "убрать из повтора" : "ещё раз в этом повторе"}` : `${x.n}: снова через ${formatInterval(intervals[i])}`}>
            <b>{x.n}</b>
            <small className="num">{free ? (i ? "убрать" : "ещё раз") : `через ${formatInterval(intervals[i])}`}</small>
          </button>
        ))}
      </div>
    </>
  );
}
