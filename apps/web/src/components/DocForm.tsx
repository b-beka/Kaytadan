import { useEffect, useMemo, useState } from "react";
import type { Deck } from "@kaytadan/core";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { db, makeCard, uid } from "../lib/db";
import { clip, LIMITS, stamp } from "../lib/clock";
import { plural, useUi } from "../lib/ui";
import { Quiz } from "./Quiz";
import { QuestionList, SaveTestForm } from "./TestForm";
import { saveTestDeck, type SavedQuestion } from "../lib/tests";
import { startTarget, TargetFields } from "./TargetFields";

interface Props {
  /** the material with its line breaks */
  text: string;
  name: string;
  decks: Deck[];
  topicId?: string;
  onDone: (deckId: string) => void;
  onLogin: () => void;
  /** the result is on the screen (true) or the form is back (false) */
  onMade: (made: boolean) => void;
}

interface GenCard { word: string; translation: string; example?: string }
interface GenQuestion { q: string; options: string[]; answer: number; explain?: string }
type Focus = "words" | "terms" | "dates";
type Make = "cards" | "quiz" | "both";
const MAKE_KEY = "kaytadan-make";
const MAKES: [Make, string][] = [["cards", "Карточки"], ["quiz", "Тест"], ["both", "Всё сразу"]];

/** The AI reads at most this much at once (the server's limit), so a book is studied part by part. */
const PART = 12_000;
/** Splits a long text into parts of up to PART characters, cutting after a sentence where possible. */
function splitParts(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > PART) {
    const slice = rest.slice(0, PART);
    const cut = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
    const end = cut > PART * 0.6 ? cut + 1 : PART;
    parts.push(rest.slice(0, end).trim());
    rest = rest.slice(end);
  }
  if (rest.trim()) parts.push(rest.trim());
  return parts;
}

type GenResult = { kind: "cards"; cards: GenCard[] } | { kind: "quiz"; questions: GenQuestion[] };

const toSaved = (qs: GenQuestion[]): SavedQuestion[] =>
  qs.map((q) => ({ q: q.q, a: q.options[q.answer], wrong: q.options.filter((_, i) => i !== q.answer), ...(q.explain ? { explain: q.explain } : {}) }));

/** A lecture or any other text: the AI makes cards, a test, or both from it. */
export function DocForm({ text: raw, name, decks, topicId, onDone, onLogin, onMade }: Props) {
  const { server, user } = useAccount();
  const [ready, setReady] = useState<boolean | null>(null);
  const [kind, setKindState] = useState<Make>(() => {
    const v = localStorage.getItem(MAKE_KEY);
    return v === "quiz" || v === "both" ? v : "cards";
  });
  const [focus, setFocus] = useState<Focus>("terms");
  const [part, setPart] = useState(0);
  const [count, setCount] = useState(10);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [cards, setCards] = useState<GenCard[] | null>(null);
  const [questions, setQuestions] = useState<GenQuestion[] | null>(null);

  useEffect(() => {
    if (!user) return;
    api<{ ready: boolean }>("/api/ai/status").then((s) => setReady(s.ready), () => setReady(false));
  }, [user]);

  const made = !!(cards || questions);
  useEffect(() => onMade(made), [made, onMade]);

  const text = useMemo(() => raw.replace(/\s+/g, " ").trim(), [raw]);
  const parts = useMemo(() => splitParts(text), [text]);
  // the choice is remembered: next time the same way of studying is offered first
  const setKind = (k: Make) => {
    setKindState(k);
    localStorage.setItem(MAKE_KEY, k);
  };

  if (text.length < 50) return <p className="note">Текста слишком мало, чтобы сделать из него карточки или тест.</p>;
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

  const ask = (k: "cards" | "quiz") =>
    api<GenResult>("/api/ai/generate", { body: { kind: k, text: parts[part] ?? text.slice(0, PART), count, lang: "ru", ...(k === "cards" ? { focus } : {}) } });

  const generate = async () => {
    setError("");
    let got: GenCard[] | null = null;
    try {
      if (kind !== "quiz") {
        setBusy("ИИ делает карточки…");
        const r = await ask("cards");
        if (r.kind === "cards") got = r.cards;
      }
      if (kind !== "cards") {
        setBusy("ИИ составляет вопросы…");
        const r = await ask("quiz");
        if (r.kind === "quiz") setQuestions(r.questions);
      }
    } catch (e) {
      const why = e instanceof ApiError ? e.message : "Не получилось, попробуйте ещё раз";
      // the cards are ready even if the questions failed
      setError(got ? `Вопросы не получились: ${why}` : why);
    } finally {
      setCards(got);
      setBusy("");
    }
  };
  const back = () => {
    setCards(null);
    setQuestions(null);
    setError("");
  };

  if (cards)
    return (
      <>
        {error && <p className="form-error" role="alert">{error}</p>}
        <CardsResult cards={cards} questions={toSaved(questions ?? [])} focus={focus} name={name} decks={decks} topicId={topicId} onBack={back} onSaved={onDone} />
      </>
    );
  if (questions) return <QuizResult questions={questions} name={name} decks={decks} topicId={topicId} onNew={back} onSaved={onDone} />;

  return (
    <>
      <div className="field">
        <span className="label">Что сделать</span>
        <div className="seg" role="group" aria-label="Что сделать" style={{ ["--n" as string]: 3 }}>
          {MAKES.map(([k, n]) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{n}</button>)}
        </div>
      </div>
      {kind !== "quiz" && (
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
      <div className="field">
        <label htmlFor="doc-count">{kind === "cards" ? "Сколько карточек" : kind === "quiz" ? "Сколько вопросов" : "Сколько карточек и столько же вопросов"}</label>
        <select id="doc-count" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          {[5, 10, 15, 20].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      <button className="btn primary" onClick={generate} disabled={!!busy}>
        {busy || (kind === "cards" ? "Сделать карточки" : kind === "quiz" ? "Сделать тест" : "Сделать карточки и тест")}
      </button>
      {busy && <p className="note">Обычно это занимает {kind === "both" ? "до минуты" : "10–40 секунд"}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </>
  );
}

/** The AI's test: take it now, or keep it in a topic to take again and study. */
function QuizResult({ questions, name, decks, topicId, onNew, onSaved }: { questions: GenQuestion[]; name: string; decks: Deck[]; topicId?: string; onNew: () => void; onSaved: (deckId: string) => void }) {
  const [saving, setSaving] = useState(false);
  if (saving) return <SaveTestForm items={toSaved(questions)} decks={decks} topicId={topicId} defaultName={name} onSaved={onSaved} onBack={() => setSaving(false)} />;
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

function CardsResult({ cards, questions, focus, name, decks, topicId, onBack, onSaved }: {
  cards: GenCard[]; questions: SavedQuestion[]; focus: Focus; name: string; decks: Deck[]; topicId?: string; onBack: () => void; onSaved: (deckId: string) => void;
}) {
  const { toast } = useUi();
  const [target, setTarget] = useState(() => startTarget(decks, topicId, name, focus === "words" ? "en-US" : "ru-RU"));
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const now = stamp();
    let deckId = target.id;
    const safe = cards.map((c) => ({ word: clip(c.word, LIMITS.word)!, translation: clip(c.translation, LIMITS.text), example: clip(c.example, LIMITS.text) }));
    // all or nothing: a topic never appears with half of the material
    await db.transaction("rw", db.decks, db.cards, async () => {
      if (deckId === "new") {
        deckId = uid();
        const kind = focus === "words" ? {} : { kind: "subject" as const };
        await db.decks.add({ id: deckId, name: clip(target.name.trim(), LIMITS.deckName) || "Из текста", lang: target.lang, ...kind, createdAt: now, updatedAt: now });
      }
      await db.cards.bulkAdd(safe.map((w, i) => makeCard(deckId, w, now + i)));
      if (questions.length) await saveTestDeck(questions, deckId, "");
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
      <TargetFields decks={decks} value={target} onChange={setTarget} withLang langLabel="Язык озвучки" />
      <div className="btn-row">
        <button className="btn" onClick={onBack} disabled={busy}>Назад</button>
        <button className="btn primary" onClick={save} disabled={busy}>Добавить {cards.length + questions.length}</button>
      </div>
    </>
  );
}
