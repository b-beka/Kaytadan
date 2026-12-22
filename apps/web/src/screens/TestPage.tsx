import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { inLang, isTestTopic, normalizeAnswer, pickDistractors, shuffle, wrongList, type Deck } from "@kaytadan/core";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { langCode } from "../lib/enrich";
import { db } from "../lib/db";
import { plural, useUi } from "../lib/ui";
import { readRun, saveRun, type TestRun } from "../lib/testRun";
import { Quiz, TypedQuiz, type ChoiceQuestion, type TypedQuestion } from "../components/Quiz";
import { SubHead } from "../components/SubHead";
import { TopicPick, useTopicPick } from "../components/TopicPick";

interface Props {
  decks: Deck[];
  defaultDeckId?: string;
  /** opened from this topic: the test starts with it alone */
  topicId?: string;
  onBack: () => void;
  onLogin: () => void;
}

type Run = { kind: "choice"; questions: ChoiceQuestion[]; start?: TestRun } | { kind: "type"; items: TypedQuestion[] };

type Which = "all" | "fresh" | "missed";
const COUNT_KEY = "kaytadan-test-count";
const readCount = () => {
  try {
    const v = localStorage.getItem(COUNT_KEY);
    return v !== null && [0, 5, 10, 20, 50].includes(Number(v)) ? Number(v) : 20;
  } catch {
    return 20;
  }
};

/** A test takes a page of its own: first what to ask, then the questions one by one. */
export function TestPage({ decks, defaultDeckId, topicId, onBack, onLogin }: Props) {
  return (
    <div className="test-page">
      <SubHead title="Тест" note={decks.find((d) => d.id === topicId)?.name} onBack={onBack} />
      <TestForm decks={decks} defaultDeckId={topicId ?? defaultDeckId} onlyDefault={!!topicId} onLogin={onLogin} />
    </div>
  );
}

/** What a test needs from a card. "id" is the person's own card, so that mistakes get to its "Слабые места". */
export interface TestCard { id?: string; word: string; translation?: string; wrong?: string; example?: string; note?: string }

/** A test from the user's own cards (or from the given ones): the question is the front, the answer is the back. */
export function TestForm({ decks = [], defaultDeckId, onlyDefault, given, onLogin, onResult }: {
  decks?: Deck[]; defaultDeckId?: string; onlyDefault?: boolean; given?: TestCard[]; onLogin: () => void; onResult?: (right: number, total: number) => void;
}) {
  const { prefs } = useUi();
  const { server, user } = useAccount();
  // one topic or several: their cards are mixed into one test
  const [deckIds, setDeckIds] = useTopicPick(decks, defaultDeckId, onlyDefault);
  const idsKey = deckIds.join(",");
  const [count, setCountState] = useState(readCount);
  const setCount = (n: number) => {
    setCountState(n);
    try {
      localStorage.setItem(COUNT_KEY, String(n));
    } catch {
      /* ignore */
    }
  };
  const [which, setWhich] = useState<Which | null>(null);
  const [format, setFormat] = useState<"choice" | "type">("choice");
  const [source, setSource] = useState<"deck" | "ai">("deck");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [run, setRun] = useState<Run | null>(null);

  const stored = useLiveQuery(
    () => (deckIds.length && !given ? db.cards.where("deckId").anyOf(deckIds).filter((c) => !c.deleted && !!c.translation?.trim()).toArray() : []),
    [idsKey, !given],
  );
  // course cards come in the chosen language
  const all: TestCard[] = (given ? given.filter((c) => !!c.translation?.trim()) : (stored ?? [])).map((c) => inLang(c, prefs.courseLang));
  // a topic of test questions is gone through in parts: the ones not asked yet, or only the mistakes
  const testTopic = !given && isTestTopic(stored ?? []);
  const ids = (f: (c: NonNullable<typeof stored>[number]) => boolean) => new Set((stored ?? []).filter(f).map((c) => c.id));
  const fresh = ids((c) => c.state === "new"), missed = ids((c) => !!c.missAt);
  const parts: [Which, string, number][] = [["all", "Все", all.length], ["fresh", "Не отвечал", fresh.size], ["missed", "Ошибки", missed.size]];
  // by default the rest of the topic, once a part of it is done
  const wanted = which ?? (fresh.size && fresh.size < all.length ? "fresh" : "all");
  const part: Which = testTopic && parts.some(([k, , n]) => k === wanted && n > 0) ? wanted : "all";
  const cards = part === "all" ? all : all.filter((c) => (part === "fresh" ? fresh : missed).has(c.id!));
  const answers = new Set(cards.map((c) => normalizeAnswer(c.translation!))).size;
  // cards from an imported test bring their own wrong options
  const own = cards.filter((c) => wrongList(c.wrong).length > 0).length;
  const aiReady = server === "online" && !!user;

  // a test left unfinished is opened where it stopped; it is dropped if its questions are gone
  const left = !given && stored?.length ? readRun(deckIds) : null;
  const unfinished = left && left.i < left.order.length && left.order.every((q) => stored!.some((c) => c.id === q.id)) ? left : null;
  const resume = () => unfinished && setRun({ kind: "choice", questions: unfinished.order, start: unfinished });
  const loaded = !!given || !!stored?.length || !deckIds.length;
  useEffect(() => {
    if (loaded) resume();
    // only when the page opens: later the person may have chosen to set up another test
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  if (run?.kind === "choice") return <Quiz questions={run.questions} start={run.start} onProgress={given ? undefined : (r) => saveRun(deckIds, r)} onResult={onResult} onNew={() => setRun(null)} newLabel="Настроить тест" />;
  if (run?.kind === "type") return <TypedQuiz items={run.items} onResult={onResult} onNew={() => setRun(null)} newLabel="Настроить тест" />;

  const tooFew = cards.length < (own ? 1 : 2);
  const deckOptionsLow = format === "choice" && source === "deck" && answers < 4 && own < cards.length;

  const start = async () => {
    setError("");
    const picked = shuffle(cards).slice(0, count || cards.length);
    if (format === "type") {
      setRun({ kind: "type", items: picked.map((c) => ({ id: c.id, q: c.word, a: c.translation!, explain: c.example || c.note, own: testTopic })) });
      return;
    }
    let ai: string[][] = [];
    // only cards without their own options need the AI
    const needAi = picked.filter((c) => !wrongList(c.wrong).length);
    if (source === "ai" && needAi.length) {
      setBusy(true);
      try {
        const items = needAi.map((c) => ({ q: c.word.slice(0, 500), a: c.translation!.slice(0, 500) }));
        const got = (await api<{ options: string[][] }>("/api/ai/options", { body: { items, lang: langCode(prefs.nativeLang) } })).options;
        ai = picked.map((c) => { const k = needAi.indexOf(c); return k >= 0 ? got[k] ?? [] : []; });
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Не получилось, попробуйте ещё раз");
        return;
      } finally {
        setBusy(false);
      }
    }
    const pool = all.map((c) => c.translation!);
    const questions = picked.map((c, i) => {
      const right = c.translation!;
      // where the AI failed for a question, its options come from the deck
      const mine = wrongList(c.wrong);
      const wrong = mine.length ? mine : ai[i]?.length ? ai[i] : pickDistractors(right, pool);
      const options = shuffle([right, ...wrong]);
      return { id: c.id, q: c.word, options, answer: options.indexOf(right), explain: c.example || c.note, own: testTopic && mine.length > 0 };
    });
    setRun({ kind: "choice", questions });
  };

  return (
    <>
      {unfinished && (
        <button className="btn primary topic-go" onClick={resume}>
          Продолжить тест
          <small className="num">вопрос {unfinished.i + 1} из {unfinished.order.length}</small>
        </button>
      )}
      {!given && <TopicPick decks={decks} value={deckIds} onChange={setDeckIds} note={testTopic ? `${all.length} ${plural(all.length, "вопрос", "вопроса", "вопросов")}` : `${all.length} ${plural(all.length, "карточка", "карточки", "карточек")} с ответом`} />}
      {testTopic && (fresh.size < all.length || missed.size > 0) && (
        <div className="field">
          <span className="label">Какие вопросы</span>
          <div className="seg" role="group" aria-label="Какие вопросы" style={{ ["--n" as string]: 3 }}>
            {parts.map(([k, name, n]) => (
              <button key={k} aria-pressed={part === k} disabled={!n} onClick={() => setWhich(k)}>{name} · {n}</button>
            ))}
          </div>
        </div>
      )}
      <div className="field">
        <span className="label">Как отвечать</span>
        <div className="seg" role="group" aria-label="Как отвечать" style={{ ["--n" as string]: 2 }}>
          <button aria-pressed={format === "choice"} onClick={() => setFormat("choice")}>Выбрать вариант</button>
          <button aria-pressed={format === "type"} onClick={() => setFormat("type")}>Написать</button>
        </div>
      </div>
      {format === "choice" && own < cards.length && (
        <div className="field">
          <span className="label">Неверные варианты{own > 0 ? " (для вопросов без своих)" : ""}</span>
          <div className="seg" role="group" aria-label="Неверные варианты" style={{ ["--n" as string]: 2 }}>
            <button aria-pressed={source === "deck"} onClick={() => setSource("deck")}>Из других ответов</button>
            <button aria-pressed={source === "ai"} onClick={() => setSource("ai")}>Придумает ИИ</button>
          </div>
          <small className="note">
            {source === "deck"
              ? "Варианты берутся из других карточек темы и перемешиваются."
              : "ИИ придумает правдоподобные неверные ответы, угадать будет труднее."}
          </small>
        </div>
      )}
      <div className="field">
        <label htmlFor="t-count">Сколько вопросов</label>
        <select id="t-count" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          {[5, 10, 20, 50].map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
          <option value={0}>Все ({cards.length})</option>
        </select>
      </div>

      {tooFew ? (
        <p className="note">В теме нужно хотя бы 2 карточки с ответом. Свои вопросы добавляются кнопкой «+»: вопрос — на лицевой стороне, ответ — на обороте.</p>
      ) : deckOptionsLow ? (
        <p className="note">Для вариантов из темы нужно хотя бы 4 разных ответа. Выберите «Придумает ИИ» или «Написать».</p>
      ) : format === "choice" && source === "ai" && !aiReady ? (
        server === "online" ? (
          <>
            <p className="note">Чтобы ИИ придумал варианты, войдите в аккаунт.</p>
            <button className="btn" onClick={onLogin}>Войти</button>
          </>
        ) : (
          <p className="note">ИИ работает через ваш сервер, а он сейчас недоступен. Выберите «Из других ответов» или «Написать».</p>
        )
      ) : (
        <button className={`btn ${unfinished ? "" : "primary"}`} style={{ minHeight: 50 }} onClick={start} disabled={busy}>
          {busy ? "ИИ придумывает варианты…" : unfinished ? "Начать новый тест" : "Начать тест"}
        </button>
      )}
      {busy && <p className="note">Обычно это занимает 10–40 секунд.</p>}
      {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
    </>
  );
}
