import { useEffect, useState } from "react";
import type { Deck } from "@kaytadan/core";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { db, makeCard, uid } from "../lib/db";
import { DOC_ACCEPT, readDocText } from "../lib/docText";
import { clip, LIMITS, stamp } from "../lib/clock";
import { plural, useUi } from "../lib/ui";
import { Sheet } from "./Sheet";
import { LANGS } from "./DeckSheet";

interface Props {
  open: boolean;
  decks: Deck[];
  onClose: () => void;
  onDone: (deckId: string) => void;
  onLogin: () => void;
}

interface GenCard { word: string; translation: string; example?: string }
interface GenQuestion { q: string; options: string[]; answer: number; explain?: string }
type GenResult = { kind: "cards"; cards: GenCard[] } | { kind: "quiz"; questions: GenQuestion[] };

/** Percent of right answers and a mark on the 5-point scale: 90%+ → 5, 75%+ → 4, 50%+ → 3, otherwise 2. */
export function grade(right: number, total: number): { percent: number; mark: number } {
  const percent = total ? Math.round((right / total) * 100) : 0;
  return { percent, mark: percent >= 90 ? 5 : percent >= 75 ? 4 : percent >= 50 ? 3 : 2 };
}

export function DocSheet({ open, decks, onClose, onDone, onLogin }: Props) {
  return (
    <Sheet open={open} title="Из документа" onClose={onClose}>
      {open && <DocForm decks={decks} onClose={onClose} onDone={onDone} onLogin={onLogin} />}
    </Sheet>
  );
}

function DocForm({ decks, onClose, onDone, onLogin }: Omit<Props, "open">) {
  const { server, user } = useAccount();
  const { toast } = useUi();
  const [ready, setReady] = useState<boolean | null>(null);
  const [fileName, setFileName] = useState("");
  const [text, setText] = useState("");
  const [over, setOver] = useState(false);
  const [kind, setKind] = useState<"cards" | "quiz">("cards");
  const [count, setCount] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GenResult | null>(null);

  useEffect(() => {
    if (!user) return;
    api<{ ready: boolean }>("/api/ai/status").then((s) => setReady(s.ready), () => setReady(false));
  }, [user]);

  if (server === "checking") return <p className="note">Проверяем сервер…</p>;
  if (server === "offline")
    return <p className="note">ИИ работает через ваш сервер, а он сейчас недоступен. Карточки и учёба при этом работают как обычно.</p>;
  if (!user)
    return (
      <>
        <p className="note">Чтобы делать карточки и тесты из документов, войдите в аккаунт.</p>
        <button className="btn primary" onClick={onLogin}>Войти</button>
      </>
    );
  if (ready === false) return <p className="note">ИИ на сервере не настроен: впишите ключ OpenRouter в AI_KEY в файле apps/server/.env и перезапустите сервер.</p>;

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    setResult(null);
    setText("");
    setFileName(f.name);
    try {
      setText(await readDocText(f));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось прочитать файл");
    }
  };

  const generate = async () => {
    setBusy(true);
    setError("");
    try {
      setResult(await api<GenResult>("/api/ai/generate", { body: { kind, text: text.slice(0, 24_000), count, lang: "ru" } }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Не получилось, попробуйте ещё раз");
    } finally {
      setBusy(false);
    }
  };

  if (result?.kind === "cards")
    return <CardsResult cards={result.cards} fileName={fileName} decks={decks} onBack={() => setResult(null)} onSaved={(id, n) => { toast(`Добавлено ${n} ${plural(n, "карточка", "карточки", "карточек")}`); onDone(id); onClose(); }} />;
  if (result?.kind === "quiz") return <Quiz questions={result.questions} onNew={() => setResult(null)} />;

  return (
    <>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); }}
      >
        <b>{fileName || "Выберите или перетащите документ"}</b>
        {text ? `${text.length.toLocaleString("ru-RU")} символов${text.length > 12_000 ? " · ИИ прочитает первые 12 000" : ""}` : "PDF, Word (.docx) или TXT · лекция, статья, глава учебника"}
        <input type="file" hidden accept={DOC_ACCEPT} onChange={(e) => pick(e.target.files?.[0])} />
      </label>

      {text && (
        <>
          <div className="seg" role="group" aria-label="Что сделать" style={{ ["--n" as string]: 2 }}>
            <button aria-pressed={kind === "cards"} onClick={() => setKind("cards")}>Карточки</button>
            <button aria-pressed={kind === "quiz"} onClick={() => setKind("quiz")}>Тест</button>
          </div>
          <div className="field">
            <label htmlFor="doc-count">{kind === "cards" ? "Сколько карточек" : "Сколько вопросов"}</label>
            <select id="doc-count" value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[5, 10, 15, 20].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>
          <button className="btn primary" style={{ minHeight: 50 }} onClick={generate} disabled={busy}>
            {busy ? "ИИ читает документ…" : kind === "cards" ? "Сделать карточки" : "Сделать тест"}
          </button>
          {busy && <p className="note">Обычно это занимает 10–40 секунд.</p>}
        </>
      )}
      {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
    </>
  );
}

function CardsResult({ cards, fileName, decks, onBack, onSaved }: { cards: GenCard[]; fileName: string; decks: Deck[]; onBack: () => void; onSaved: (deckId: string, n: number) => void }) {
  const [target, setTarget] = useState("new");
  const [name, setName] = useState(fileName.replace(/\.[^.]+$/, ""));
  const [lang, setLang] = useState("ru-RU");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const now = stamp();
    let deckId = target;
    if (target === "new") {
      deckId = uid();
      await db.decks.add({ id: deckId, name: clip(name.trim(), LIMITS.deckName) || "Из документа", lang, createdAt: now, updatedAt: now });
    }
    const safe = cards.map((c) => ({ word: clip(c.word, LIMITS.word)!, translation: clip(c.translation, LIMITS.text), example: clip(c.example, LIMITS.text) }));
    await db.cards.bulkAdd(safe.map((w, i) => makeCard(deckId, w, now + i)));
    onSaved(deckId, cards.length);
  };

  return (
    <>
      <div>
        <div className="label" style={{ marginBottom: 6 }}>ИИ выбрал {cards.length} {plural(cards.length, "термин", "термина", "терминов")}</div>
        <div className="list doc-cards">
          {cards.map((c, i) => (
            <div className="item" key={i}>
              <b>{c.word}</b> — {c.translation}
              {c.example && <small>{c.example}</small>}
            </div>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="doc-target">Куда добавить</label>
        <select id="doc-target" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="new">Новая колода</option>
          {decks.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </div>
      {target === "new" && (
        <div className="field-row">
          <div className="field">
            <label htmlFor="doc-name">Название</label>
            <input id="doc-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Из документа" />
          </div>
          <div className="field">
            <label htmlFor="doc-lang">Язык терминов</label>
            <select id="doc-lang" value={lang} onChange={(e) => setLang(e.target.value)}>
              {LANGS.map(([v, n]) => (
                <option key={v} value={v}>{n}</option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="btn-row">
        <button className="btn" onClick={onBack} disabled={busy}>Назад</button>
        <button className="btn primary" onClick={save} disabled={busy}>Добавить {cards.length}</button>
      </div>
    </>
  );
}

const shuffle = <T,>(a: T[]) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};

function Quiz({ questions, onNew }: { questions: GenQuestion[]; onNew: () => void }) {
  const [order, setOrder] = useState(() => shuffle(questions));
  const [i, setI] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  const [right, setRight] = useState(0);

  const restart = () => {
    setOrder(shuffle(questions));
    setI(0);
    setChosen(null);
    setRight(0);
  };

  if (i >= order.length) {
    const { percent, mark } = grade(right, order.length);
    return (
      <>
        <div className="quiz-score">
          <span>Тест завершён</span>
          <b>{percent}%</b>
          <span>Правильно {right} из {order.length} · оценка {mark}</span>
        </div>
        <div className="btn-row">
          <button className="btn" onClick={onNew}>Другой тест</button>
          <button className="btn primary" onClick={restart}>Пройти заново</button>
        </div>
      </>
    );
  }

  const q = order[i];
  const answer = (k: number) => {
    setChosen(k);
    if (k === q.answer) setRight((r) => r + 1);
  };
  const next = () => {
    setI(i + 1);
    setChosen(null);
  };

  return (
    <>
      <div className="quiz-head">
        <span>Вопрос {i + 1} из {order.length}</span>
        <span>Верно: {right}</span>
      </div>
      <p className="quiz-q">{q.q}</p>
      <div className="quiz-opts">
        {q.options.map((o, k) => {
          const state = chosen === null ? "" : k === q.answer ? "right" : k === chosen ? "wrong" : "";
          return (
            <button key={k} className={`quiz-opt ${state}`} disabled={chosen !== null} onClick={() => answer(k)}>
              {state && <span className="mark">{state === "right" ? "верно" : "ваш ответ"}</span>}
              {o}
            </button>
          );
        })}
      </div>
      {chosen !== null && (
        <>
          {q.explain && <p className="note">{q.explain}</p>}
          <button className="btn primary" onClick={next}>{i === order.length - 1 ? "Результат" : "Дальше"}</button>
        </>
      )}
    </>
  );
}
