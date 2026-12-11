import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { inLang, normalizeAnswer, pickDistractors, shuffle, wrongList, type Deck } from "@kaytadan/core";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { langCode } from "../lib/enrich";
import { db } from "../lib/db";
import { useUi } from "../lib/ui";
import { Sheet } from "./Sheet";
import { Quiz, TypedQuiz, type ChoiceQuestion, type TypedQuestion } from "./Quiz";

interface Props {
  open: boolean;
  decks: Deck[];
  defaultDeckId?: string;
  onClose: () => void;
  onLogin: () => void;
}

type Run = { kind: "choice"; questions: ChoiceQuestion[] } | { kind: "type"; items: TypedQuestion[] };

export function TestSheet({ open, decks, defaultDeckId, onClose, onLogin }: Props) {
  return (
    <Sheet open={open} title="Тест по теме" onClose={onClose}>
      {open && <TestForm decks={decks} defaultDeckId={defaultDeckId} onLogin={onLogin} />}
    </Sheet>
  );
}

/** What a test needs from a card. "id" is the person's own card, so that mistakes get to its "Слабые места". */
export interface TestCard { id?: string; word: string; translation?: string; wrong?: string; example?: string; note?: string }

/** A test from the user's own cards (or from the given ones): the question is the front, the answer is the back. */
export function TestForm({ decks = [], defaultDeckId, given, onLogin, onResult }: {
  decks?: Deck[]; defaultDeckId?: string; given?: TestCard[]; onLogin: () => void; onResult?: (right: number, total: number) => void;
}) {
  const { prefs } = useUi();
  const { server, user } = useAccount();
  const [deckId, setDeckId] = useState(defaultDeckId ?? decks[0]?.id ?? "");
  const [count, setCount] = useState(10);
  const [format, setFormat] = useState<"choice" | "type">("choice");
  const [source, setSource] = useState<"deck" | "ai">("deck");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [run, setRun] = useState<Run | null>(null);

  const stored = useLiveQuery(
    () => (deckId && !given ? db.cards.where("deckId").equals(deckId).filter((c) => !c.deleted && !!c.translation?.trim()).toArray() : []),
    [deckId, !given],
  );
  // course cards come in the chosen language
  const cards: TestCard[] = (given ? given.filter((c) => !!c.translation?.trim()) : (stored ?? [])).map((c) => inLang(c, prefs.courseLang));
  const answers = new Set(cards.map((c) => normalizeAnswer(c.translation!))).size;
  // cards from an imported test bring their own wrong options
  const own = cards.filter((c) => wrongList(c.wrong).length > 0).length;
  const aiReady = server === "online" && !!user;

  if (run?.kind === "choice") return <Quiz questions={run.questions} onResult={onResult} onNew={() => setRun(null)} newLabel="Настроить тест" />;
  if (run?.kind === "type") return <TypedQuiz items={run.items} onResult={onResult} onNew={() => setRun(null)} newLabel="Настроить тест" />;

  const tooFew = cards.length < 2;
  const deckOptionsLow = format === "choice" && source === "deck" && answers < 4 && own < cards.length;

  const start = async () => {
    setError("");
    const picked = shuffle(cards).slice(0, count || cards.length);
    if (format === "type") {
      setRun({ kind: "type", items: picked.map((c) => ({ id: c.id, q: c.word, a: c.translation!, explain: c.example || c.note })) });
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
    const pool = cards.map((c) => c.translation!);
    const questions = picked.map((c, i) => {
      const right = c.translation!;
      // where the AI failed for a question, its options come from the deck
      const mine = wrongList(c.wrong);
      const wrong = mine.length ? mine : ai[i]?.length ? ai[i] : pickDistractors(right, pool);
      const options = shuffle([right, ...wrong]);
      return { id: c.id, q: c.word, options, answer: options.indexOf(right), explain: c.example || c.note };
    });
    setRun({ kind: "choice", questions });
  };

  return (
    <>
      {!given && (
        <div className="field">
          <label htmlFor="t-deck">Тема</label>
          <select id="t-deck" value={deckId} onChange={(e) => setDeckId(e.target.value)}>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <span className="label">Как отвечать</span>
        <div className="seg" role="group" aria-label="Как отвечать" style={{ ["--n" as string]: 2 }}>
          <button aria-pressed={format === "choice"} onClick={() => setFormat("choice")}>Выбрать вариант</button>
          <button aria-pressed={format === "type"} onClick={() => setFormat("type")}>Написать</button>
        </div>
      </div>
      {format === "choice" && own > 0 && own === cards.length && (
        <p className="note" style={{ margin: 0 }}>У вопросов этой темы свои варианты ответа — они и будут в тесте.</p>
      )}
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
        <button className="btn primary" style={{ minHeight: 50 }} onClick={start} disabled={busy}>
          {busy ? "ИИ придумывает варианты…" : "Начать тест"}
        </button>
      )}
      {busy && <p className="note">Обычно это занимает 10–40 секунд.</p>}
      {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
    </>
  );
}
