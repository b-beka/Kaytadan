import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { isHeading, type Doc, type Summary } from "@kaytadan/core";
import { db } from "../lib/db";
import { cardsFrom, saveSummary, updateDoc } from "../lib/docs";
import { clip, LIMITS } from "../lib/clock";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { plural, useUi } from "../lib/ui";
import { IconMore } from "../components/Icons";
import { Sheet } from "../components/Sheet";
import { SubHead } from "../components/SubHead";

interface Props {
  docId: string;
  /** opened from a card: the part and the paragraph to show */
  at?: { part: number; par: number };
  onBack: () => void;
  /** make more cards or questions from this part */
  onMake: (doc: Doc, part: number, kind: "cards" | "quiz") => void;
  onLogin: () => void;
}

/** One material: its text to read, the AI's summary, and more cards or questions from it. */
export function DocPage({ docId, at, onBack, onMake, onLogin }: Props) {
  const [part, setPart] = useState(at?.part ?? 0);
  const [tab, setTab] = useState<"text" | "summary" | null>(at ? "text" : null);
  const [edit, setEdit] = useState(false);
  const here = useRef<HTMLParagraphElement>(null);
  const data = useLiveQuery(async () => {
    const [doc, row, cards] = await Promise.all([db.docs.get(docId), db.parts.get(`${docId}:${part}`), cardsFrom(docId)]);
    return { doc, row, cards: cards.length };
  }, [docId, part]);

  // deleted here or on another device
  const gone = !!data && (!data.doc || !!data.doc.deleted);
  useEffect(() => {
    if (gone) onBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);
  const loaded = !!data?.row;
  useEffect(() => {
    if (loaded && at) here.current?.scrollIntoView({ block: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
  if (!data?.doc || gone) return null;

  const { doc, row, cards } = data;
  const pars = row?.text ? row.text.split("\n") : [];
  // the summary is what people come back for; before it is made the text is shown
  const view = tab ?? (row?.summary ? "summary" : "text");

  return (
    <>
      <SubHead title={doc.name} note={cards ? `${cards} ${plural(cards, "карточка", "карточки", "карточек")} из этого материала` : "Карточек из него пока нет"} onBack={onBack}>
        <button className="icon-btn" onClick={() => setEdit(true)} aria-label="Изменить или удалить материал" title="Изменить или удалить материал"><IconMore /></button>
      </SubHead>

      {doc.parts > 1 && (
        <div className="field doc-part">
          <label htmlFor="dp-part">Часть</label>
          <select id="dp-part" value={part} onChange={(e) => setPart(Number(e.target.value))}>
            {Array.from({ length: doc.parts }, (_, i) => <option key={i} value={i}>{i + 1} из {doc.parts}</option>)}
          </select>
        </div>
      )}
      <div className="btn-row">
        <button className="btn" onClick={() => onMake(doc, part, "cards")}>Ещё карточки</button>
        <button className="btn" onClick={() => onMake(doc, part, "quiz")}>Ещё вопросы</button>
      </div>
      <div className="seg doc-tabs" role="group" aria-label="Что показать" style={{ ["--n" as string]: 2 }}>
        <button aria-pressed={view === "text"} onClick={() => setTab("text")}>Текст</button>
        <button aria-pressed={view === "summary"} onClick={() => setTab("summary")}>Конспект</button>
      </div>

      {!pars.length || !row ? (
        <p className="note">Текст этой части ещё не загрузился с сервера.</p>
      ) : view === "text" ? (
        <article className="reader">
          {pars.map((p, i) => {
            const on = at?.part === part && at.par === i;
            return isHeading(p) && !on
              ? <h4 key={i}>{p}</h4>
              : <p key={i} ref={on ? here : undefined} className={on ? "here" : undefined}>{p}</p>;
          })}
        </article>
      ) : row.summary ? (
        <article className="reader summary">
          <SummaryText summary={row.summary} />
          <MakeSummary key={row.id} docId={docId} part={part} text={row.text} again onLogin={onLogin} />
        </article>
      ) : (
        <div className="reader">
          <p>Конспект — это главное из {doc.parts > 1 ? "этой части" : "материала"} по пунктам, чтобы быстро повторить перед экзаменом.</p>
          <MakeSummary key={row.id} docId={docId} part={part} text={row.text} onLogin={onLogin} />
        </div>
      )}
      <DocSheet open={edit} doc={doc} onClose={() => setEdit(false)} />
    </>
  );
}

export function SummaryText({ summary }: { summary: Summary }): ReactNode {
  return (
    <>
      {summary.about && <p className="about-it">{summary.about}</p>}
      {summary.sections.map((s, i) => (
        <section key={i}>
          {s.title && <h4>{s.title}</h4>}
          <ul>{s.points.map((p, k) => <li key={k}>{p}</li>)}</ul>
        </section>
      ))}
      <p className="note">Конспект составил ИИ. Важное сверяйте с текстом.</p>
    </>
  );
}

function MakeSummary({ docId, part, text, again, onLogin }: { docId: string; part: number; text: string; again?: boolean; onLogin: () => void }) {
  const { user, server } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (server === "offline") return again ? null : <p className="note">Конспект делает ИИ через ваш сервер, а он сейчас недоступен.</p>;
  if (!user) return again ? null : <button className="btn primary" onClick={onLogin}>Войти, чтобы сделать конспект</button>;
  if (text.length < 50) return <p className="note">В этой части слишком мало текста для конспекта.</p>;
  const make = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ summary: Summary }>("/api/ai/generate", { body: { kind: "summary", text, count: 10, lang: "ru" } });
      await saveSummary(docId, part, r.summary);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Не получилось, попробуйте ещё раз");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className={`btn ${again ? "" : "primary"}`} onClick={make} disabled={busy}>{busy ? "ИИ пишет конспект…" : again ? "Составить заново" : "Сделать конспект"}</button>
      {busy && <p className="note">Обычно это занимает 10–40 секунд.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </>
  );
}

function DocSheet({ open, doc, onClose }: { open: boolean; doc: Doc; onClose: () => void }) {
  const { toast } = useUi();
  const [name, setName] = useState(doc.name);
  useEffect(() => {
    if (open) setName(doc.name);
  }, [open, doc.name]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return toast("Введите название");
    await updateDoc(doc.id, { name: clip(name.trim(), LIMITS.deckName)! });
    onClose();
  };
  const remove = async () => {
    onClose();
    await updateDoc(doc.id, { deleted: true });
    toast(`«${doc.name}» удалён, карточки остались`, { label: "Отменить", run: () => updateDoc(doc.id, { deleted: false }) });
  };
  return (
    <Sheet open={open} title="Материал" onClose={onClose}>
      <form style={{ display: "grid", gap: 12 }} onSubmit={save}>
        <div className="field">
          <label htmlFor="doc-name">Название</label>
          <input id="doc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.deckName} autoComplete="off" />
        </div>
        <button type="submit" className="btn primary" style={{ minHeight: 50 }}>Сохранить</button>
        <button type="button" className="btn danger" style={{ minHeight: 46 }} onClick={remove}>Удалить материал</button>
        <p className="note">Удалятся текст и конспект. Карточки из этого материала останутся в теме.</p>
      </form>
    </Sheet>
  );
}
