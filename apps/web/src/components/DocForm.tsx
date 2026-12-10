import { useEffect, useState } from "react";
import { normalizeAnswer, type Deck, type Summary } from "@kaytadan/core";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { db, makeCard, uid } from "../lib/db";
import { clip, LIMITS, stamp } from "../lib/clock";
import { cardsFrom, KEEP_TABLES, keepMaterial, type Keep } from "../lib/docs";
import { plural, useUi } from "../lib/ui";
import { Quiz } from "./Quiz";
import { QuestionList, SaveTestForm } from "./TestForm";
import { saveTestDeck, type SavedQuestion } from "../lib/tests";
import { SummaryText } from "../screens/DocPage";
import { startTarget, TargetFields, type Target } from "./TargetFields";

interface Props {
  /** the material cut into parts, see splitDoc */
  parts: string[];
  name: string;
  /** the material is already kept in a topic: make more from this part */
  from?: { id: string; part: number; kind: "cards" | "quiz" };
  decks: Deck[];
  topicId?: string;
  onDone: (deckId: string) => void;
  onLogin: () => void;
  /** the result is on the screen (true) or the form is back (false) */
  onMade: (made: boolean) => void;
}

interface GenCard { word: string; translation: string; example?: string; quote?: string }
interface GenQuestion { q: string; options: string[]; answer: number; explain?: string; quote?: string }
type Focus = "words" | "terms" | "dates";
type Make = "cards" | "quiz" | "summary" | "both";
const MAKE_KEY = "kaytadan-make";
const MAKES: [Make, string][] = [["cards", "Карточки"], ["quiz", "Тест"], ["summary", "Конспект"], ["both", "Всё"]];

type GenResult = { kind: "cards"; cards: GenCard[] } | { kind: "quiz"; questions: GenQuestion[] } | { kind: "summary"; summary: Summary };

const toSaved = (qs: GenQuestion[]): SavedQuestion[] =>
  qs.map((q) => ({ q: q.q, a: q.options[q.answer], wrong: q.options.filter((_, i) => i !== q.answer), ...(q.explain ? { explain: q.explain } : {}), ...(q.quote ? { quote: q.quote } : {}) }));

/** A lecture or any other text: the AI makes cards, a test, or both from it. */
export function DocForm({ parts, name, from, decks, topicId, onDone, onLogin, onMade }: Props) {
  const { server, user } = useAccount();
  const [ready, setReady] = useState<boolean | null>(null);
  const [kind, setKindState] = useState<Make>(() => {
    if (from) return from.kind;
    const v = localStorage.getItem(MAKE_KEY);
    return v === "quiz" || v === "summary" || v === "both" ? v : "cards";
  });
  const [focus, setFocus] = useState<Focus>(() => (from && decks.find((d) => d.id === topicId)?.kind !== "subject" ? "words" : "terms"));
  const [part, setPart] = useState(from?.part ?? 0);
  const [count, setCount] = useState(10);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [cards, setCards] = useState<GenCard[] | null>(null);
  const [questions, setQuestions] = useState<GenQuestion[] | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);

  useEffect(() => {
    if (!user) return;
    api<{ ready: boolean }>("/api/ai/status").then((s) => setReady(s.ready), () => setReady(false));
  }, [user]);

  const made = !!(cards || questions || summary);
  useEffect(() => onMade(made), [made, onMade]);

  // the choice is remembered: next time the same way of studying is offered first
  const setKind = (k: Make) => {
    setKindState(k);
    if (!from) localStorage.setItem(MAKE_KEY, k);
  };

  if ((parts[part] ?? "").length < 50 && parts.length < 2) return <p className="note">Текста слишком мало, чтобы сделать из него карточки или тест.</p>;
  if (server === "checking") return <p className="note">Проверяем сервер…</p>;
  if (server === "offline")
    return <p className="note">Карточки из текста делает ИИ через ваш сервер, а он сейчас недоступен. Списки слов и готовые тесты добавляются и без него.</p>;
  if (!user)
    return (
      <>
        <p className="note">Чтобы делать карточки и тесты из текста, войдите в аккаунт.</p>
        <button className="btn primary" onClick={onLogin}>Войти</button>
      </>
    );
  if (ready === false) return <p className="note">ИИ на сервере не настроен: впишите ключ OpenRouter в AI_KEY в файле apps/server/.env и перезапустите сервер.</p>;

  const ask = (k: "cards" | "quiz" | "summary", avoid: string[] = []) =>
    api<GenResult>("/api/ai/generate", {
      body: {
        kind: k, text: parts[part], count, lang: "ru",
        ...(k === "cards" ? { focus } : {}),
        ...(avoid.length ? { avoid: avoid.slice(-60).map((w) => w.slice(0, 200)) } : {}),
      },
    });

  const generate = async () => {
    setError("");
    let got: GenCard[] = [], asked: GenQuestion[] = [], sum: Summary | null = null;
    let step = "";
    try {
      // asking again about the same text: what the topic already has must not come back
      const old = from ? (await cardsFrom(from.id, part)).sort((a, b) => a.createdAt - b.createdAt).map((c) => c.word) : [];
      const have = new Set(old.map(normalizeAnswer));
      if (kind === "cards" || kind === "both") {
        setBusy("ИИ делает карточки…");
        const r = await ask("cards", old);
        if (r.kind === "cards") got = r.cards.filter((c) => !have.has(normalizeAnswer(c.word)));
      }
      if (kind === "quiz" || kind === "both") {
        step = "Вопросы не получились: ";
        setBusy("ИИ составляет вопросы…");
        const r = await ask("quiz", old);
        if (r.kind === "quiz") asked = r.questions.filter((q) => !have.has(normalizeAnswer(q.q)));
      }
      if (kind === "summary" || (kind === "both" && !from)) {
        step = "Конспект не получился: ";
        setBusy("ИИ пишет конспект…");
        const r = await ask("summary");
        if (r.kind === "summary") sum = r.summary;
      }
      if (!got.length && !asked.length && !sum) setError("ИИ не нашёл в этой части ничего нового. Попробуйте другую часть.");
    } catch (e) {
      const why = e instanceof ApiError ? e.message : "Не получилось, попробуйте ещё раз";
      // what is ready stays ready even if the next request failed
      setError(got.length || asked.length ? step + why : why);
    } finally {
      setCards(got.length ? got : null);
      setQuestions(asked.length ? asked : null);
      setSummary(sum);
      setBusy("");
    }
  };
  const back = () => {
    setCards(null);
    setQuestions(null);
    setSummary(null);
    setError("");
  };
  const keep: Keep = { name, parts, part, id: from?.id, ...(summary ? { summary } : {}) };

  if (cards)
    return (
      <>
        {error && <p className="form-error" role="alert">{error}</p>}
        <CardsResult cards={cards} questions={toSaved(questions ?? [])} keep={keep} focus={focus} name={name} decks={decks} topicId={topicId} onBack={back} onSaved={onDone} />
      </>
    );
  if (questions) return <QuizResult questions={questions} keep={keep} name={name} decks={decks} topicId={topicId} onNew={back} onSaved={onDone} />;
  if (summary) return <SummaryResult summary={summary} keep={keep} decks={decks} topicId={topicId} onBack={back} onSaved={onDone} />;

  return (
    <>
      <div className="field">
        <span className="label">Что сделать</span>
        <div className="seg" role="group" aria-label="Что сделать" style={{ ["--n" as string]: from ? 3 : 4 }}>
          {MAKES.filter(([k]) => !from || k !== "summary").map(([k, n]) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{n}</button>)}
        </div>
      </div>
      {(kind === "cards" || kind === "both") && (
        <div className="field">
          <span className="label">Что выписать на карточки</span>
          <div className="seg" role="group" aria-label="Что выписать на карточки" style={{ ["--n" as string]: 3 }}>
            <button aria-pressed={focus === "terms"} onClick={() => setFocus("terms")}>Термины</button>
            <button aria-pressed={focus === "dates"} onClick={() => setFocus("dates")}>Даты</button>
            <button aria-pressed={focus === "words"} onClick={() => setFocus("words")}>Слова</button>
          </div>
          <small className="note">
            {focus === "terms" ? "Термин — определение." : focus === "dates" ? "Событие — дата, только из текста." : "Иностранное слово — перевод."}
          </small>
        </div>
      )}
      {parts.length > 1 && (
        <div className="field">
          <label htmlFor="doc-part">Какая часть (ИИ читает по одной)</label>
          <select id="doc-part" value={part} onChange={(e) => setPart(Number(e.target.value))}>
            {parts.map((p, i) => (
              <option key={i} value={i}>{`Часть ${i + 1} из ${parts.length}: «${p.slice(0, 40).trim()}…»`}</option>
            ))}
          </select>
        </div>
      )}
      {kind === "summary" ? <p className="note">Главное из текста по пунктам. Сохранится в теме вместе с самим текстом.</p> : <div className="field">
        <label htmlFor="doc-count">{kind === "cards" ? "Сколько карточек" : kind === "quiz" ? "Сколько вопросов" : "Сколько карточек и столько же вопросов"}</label>
        <select id="doc-count" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          {[5, 10, 15, 20].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>}
      <button className="btn primary" onClick={generate} disabled={!!busy}>
        {busy || (kind === "cards" ? "Сделать карточки" : kind === "quiz" ? "Сделать тест" : kind === "summary" ? "Сделать конспект" : from ? "Сделать карточки и тест" : "Сделать карточки, тест и конспект")}
      </button>
      {busy && <p className="note">Обычно это занимает {kind === "both" ? "одну-две минуты" : "10–40 секунд"}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </>
  );
}

/** The AI's test: take it now, or keep it in a topic to take again and study. */
function QuizResult({ questions, keep, name, decks, topicId, onNew, onSaved }: { questions: GenQuestion[]; keep: Keep; name: string; decks: Deck[]; topicId?: string; onNew: () => void; onSaved: (deckId: string) => void }) {
  const [saving, setSaving] = useState(false);
  if (saving) return <SaveTestForm items={toSaved(questions)} keep={keep} decks={decks} topicId={topicId} defaultName={name} onSaved={onSaved} onBack={() => setSaving(false)} />;
  return (
    <>
      <button className="btn save-test" onClick={() => setSaving(true)}>
        Сохранить тест в тему
        <small>чтобы пройти его ещё раз, учить или поделиться в комнате</small>
      </button>
      <Quiz questions={questions} onNew={onNew} />
    </>
  );
}

/** The chosen topic's id; a new topic is created when needed. Call inside a transaction. */
async function topicFor(target: Target, subject: boolean, now: number): Promise<string> {
  if (target.id !== "new") return target.id;
  const id = uid();
  await db.decks.add({ id, name: clip(target.name.trim(), LIMITS.deckName) || "Из текста", lang: target.lang, ...(subject ? { kind: "subject" as const } : {}), createdAt: now, updatedAt: now });
  return id;
}

/** Only the summary was asked for: the text and the summary go to a topic, cards can be made later. */
function SummaryResult({ summary, keep, decks, topicId, onBack, onSaved }: {
  summary: Summary; keep: Keep; decks: Deck[]; topicId?: string; onBack: () => void; onSaved: (deckId: string) => void;
}) {
  const { toast } = useUi();
  const [target, setTarget] = useState(() => startTarget(decks, topicId, keep.name, "ru-RU"));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const deckId = await db.transaction("rw", KEEP_TABLES, async () => {
      const id = await topicFor(target, true, stamp());
      await keepMaterial(keep, id);
      return id;
    });
    toast("Материал и конспект сохранены в теме");
    onSaved(deckId);
  };
  return (
    <>
      <article className="reader summary"><SummaryText summary={summary} /></article>
      <TargetFields decks={decks} value={target} onChange={setTarget} />
      <div className="btn-row">
        <button className="btn" onClick={onBack} disabled={busy}>Назад</button>
        <button className="btn primary" onClick={save} disabled={busy}>Сохранить</button>
      </div>
    </>
  );
}

function CardsResult({ cards, questions, keep, focus, name, decks, topicId, onBack, onSaved }: {
  cards: GenCard[]; questions: SavedQuestion[]; keep: Keep; focus: Focus; name: string; decks: Deck[]; topicId?: string; onBack: () => void; onSaved: (deckId: string) => void;
}) {
  const { toast } = useUi();
  const [target, setTarget] = useState(() => startTarget(decks, topicId, name, focus === "words" ? "en-US" : "ru-RU"));
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const now = stamp();
    const safe = cards.map((c) => ({ word: clip(c.word, LIMITS.word)!, translation: clip(c.translation, LIMITS.text), example: clip(c.example, LIMITS.text), quote: c.quote }));
    // all or nothing: a topic never appears with half of the material
    const deckId = await db.transaction("rw", KEEP_TABLES, async () => {
      const id = await topicFor(target, focus !== "words", now);
      const link = await keepMaterial(keep, id);
      await db.cards.bulkAdd(safe.map((w, i) => makeCard(id, { ...w, src: link(w) }, now + i)));
      if (questions.length) await saveTestDeck(questions, id, "", keep);
      return id;
    });
    toast(`Добавлено ${cards.length} ${plural(cards.length, "карточка", "карточки", "карточек")}` + (questions.length ? ` и ${questions.length} ${plural(questions.length, "вопрос", "вопроса", "вопросов")}` : ""));
    onSaved(deckId);
  };

  return (
    <>
      <div>
        <div className="label" style={{ marginBottom: 6 }}>{cards.length} {plural(cards.length, "карточка", "карточки", "карточек")}</div>
        <div className="list doc-cards">
          {cards.map((c, i) => (
            <div className="item" key={i}>
              <b>{c.word}</b> — {c.translation}
              {c.example && <small>{c.example}</small>}
            </div>
          ))}
        </div>
      </div>
      {questions.length > 0 && (
        <div>
          <div className="label" style={{ marginBottom: 6 }}>{questions.length} {plural(questions.length, "вопрос", "вопроса", "вопросов")} для теста</div>
          <QuestionList items={questions} />
        </div>
      )}
      {!keep.id && (
        <p className="note">
          {keep.summary ? "Текст и конспект тоже сохранятся в теме. У карточек будет ссылка «Откуда это»." : "Текст тоже сохранится в теме, а у карточек будет ссылка «Откуда это»."}
        </p>
      )}
      <TargetFields decks={decks} value={target} onChange={setTarget} withLang langLabel="Язык озвучки" />
      <div className="btn-row">
        <button className="btn" onClick={onBack} disabled={busy}>Назад</button>
        <button className="btn primary" onClick={save} disabled={busy}>Добавить {cards.length + questions.length}</button>
      </div>
    </>
  );
}
