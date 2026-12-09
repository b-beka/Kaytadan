import { useEffect, useMemo, useState } from "react";
import type { Deck } from "@kaytadan/core";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { db, makeCard, uid } from "../lib/db";
import { DOC_ACCEPT, readDocText } from "../lib/docText";
import { clip, LIMITS, stamp } from "../lib/clock";
import { plural, useUi } from "../lib/ui";
import { Sheet } from "./Sheet";
import { LANGS } from "./DeckSheet";
import { Quiz } from "./Quiz";
import { SaveTestForm } from "./TestImport";
import type { SavedQuestion } from "../lib/tests";

interface Props {
  open: boolean;
  decks: Deck[];
  onClose: () => void;
  onDone: (deckId: string) => void;
  onLogin: () => void;
}

interface GenCard { word: string; translation: string; example?: string }
interface GenQuestion { q: string; options: string[]; answer: number; explain?: string }
type Focus = "words" | "terms" | "dates";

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
  const [focus, setFocus] = useState<Focus>("terms");
  const [part, setPart] = useState(0);
  const [count, setCount] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GenResult | null>(null);

  useEffect(() => {
    if (!user) return;
    api<{ ready: boolean }>("/api/ai/status").then((s) => setReady(s.ready), () => setReady(false));
  }, [user]);

  const parts = useMemo(() => (text ? splitParts(text) : []), [text]);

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
    setPart(0);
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
      const body = { kind, text: parts[part] ?? text.slice(0, PART), count, lang: "ru", ...(kind === "cards" ? { focus } : {}) };
      setResult(await api<GenResult>("/api/ai/generate", { body }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Не получилось, попробуйте ещё раз");
    } finally {
      setBusy(false);
    }
  };

  if (result?.kind === "cards")
    return <CardsResult cards={result.cards} focus={focus} fileName={fileName} decks={decks} onBack={() => setResult(null)} onSaved={(id, n) => { toast(`Добавлено ${n} ${plural(n, "карточка", "карточки", "карточек")}`); onDone(id); onClose(); }} />;
  if (result?.kind === "quiz")
    return <QuizResult questions={result.questions} fileName={fileName} decks={decks} onNew={() => setResult(null)} onSaved={(id) => { onDone(id); onClose(); }} />;

  return (
    <>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); }}
      >
        <b>{fileName || "Выберите или перетащите документ"}</b>
        {text
          ? `${text.length.toLocaleString("ru-RU")} символов${parts.length > 1 ? ` · ${parts.length} ${plural(parts.length, "часть", "части", "частей")}, ИИ читает по одной` : ""}`
          : "PDF, Word (.docx) или TXT · лекция, статья, глава, книга"}
        <input type="file" hidden accept={DOC_ACCEPT} onChange={(e) => pick(e.target.files?.[0])} />
      </label>

      {text && (
        <>
          <div className="seg" role="group" aria-label="Что сделать" style={{ ["--n" as string]: 2 }}>
            <button aria-pressed={kind === "cards"} onClick={() => setKind("cards")}>Карточки</button>
            <button aria-pressed={kind === "quiz"} onClick={() => setKind("quiz")}>Тест</button>
          </div>
          {kind === "cards" && (
            <div className="field">
              <span className="label">Что выписать</span>
              <div className="seg" role="group" aria-label="Что выписать" style={{ ["--n" as string]: 3 }}>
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
              <label htmlFor="doc-part">Какая часть</label>
              <select id="doc-part" value={part} onChange={(e) => setPart(Number(e.target.value))}>
                {parts.map((p, i) => (
                  <option key={i} value={i}>{`Часть ${i + 1}: «${p.slice(0, 40).trim()}…»`}</option>
                ))}
              </select>
            </div>
          )}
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

/** The AI's test: take it now, or keep it as a deck to take again and study. */
function QuizResult({ questions, fileName, decks, onNew, onSaved }: { questions: GenQuestion[]; fileName: string; decks: Deck[]; onNew: () => void; onSaved: (deckId: string) => void }) {
  const [saving, setSaving] = useState(false);
  const items: SavedQuestion[] = questions.map((q) => ({
    q: q.q,
    a: q.options[q.answer],
    wrong: q.options.filter((_, i) => i !== q.answer),
    ...(q.explain ? { explain: q.explain } : {}),
  }));
  if (saving)
    return <SaveTestForm items={items} decks={decks} defaultName={fileName.replace(/\.[^.]+$/, "") || "Тест из документа"} onSaved={onSaved} onBack={() => setSaving(false)} />;
  return (
    <>
      <button className="btn save-test" onClick={() => setSaving(true)}>
        Сохранить тест как колоду
        <small>чтобы пройти его ещё раз, учить или поделиться в комнате</small>
      </button>
      <Quiz questions={questions} onNew={onNew} />
    </>
  );
}

function CardsResult({ cards, focus, fileName, decks, onBack, onSaved }: { cards: GenCard[]; focus: Focus; fileName: string; decks: Deck[]; onBack: () => void; onSaved: (deckId: string, n: number) => void }) {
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
      const kind = focus === "words" ? {} : { kind: "subject" as const };
      await db.decks.add({ id: deckId, name: clip(name.trim(), LIMITS.deckName) || "Из документа", lang, ...kind, createdAt: now, updatedAt: now });
    }
    const safe = cards.map((c) => ({ word: clip(c.word, LIMITS.word)!, translation: clip(c.translation, LIMITS.text), example: clip(c.example, LIMITS.text) }));
    await db.cards.bulkAdd(safe.map((w, i) => makeCard(deckId, w, now + i)));
    onSaved(deckId, cards.length);
  };

  return (
    <>
      <div>
        <div className="label" style={{ marginBottom: 6 }}>ИИ выбрал {cards.length} {plural(cards.length, "карточку", "карточки", "карточек")}</div>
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
