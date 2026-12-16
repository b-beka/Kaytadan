import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { checkNumber, inLang, tickets, translated, type Card, type CourseLang, type Lesson } from "@kaytadan/core";
import { answer, db } from "../lib/db";
import { plural, useUi } from "../lib/ui";
import { SubHead } from "../components/SubHead";
import { LangToggle } from "../components/LangToggle";

const passed = (cards: Card[]) => cards.every((c) => c.state !== "new");
const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)];

/** A course made of exam tickets: the list of tickets, or one ticket as a lesson. */
export function Course({ deckId, ticket, onTicket, onBack, onStudy }: {
  deckId: string; ticket?: number; onTicket: (n: number, how: "push" | "replace") => void; onBack: () => void; onStudy: () => void;
}) {
  const { prefs } = useUi();
  const deck = useLiveQuery(() => db.decks.get(deckId), [deckId]);
  const cards = useLiveQuery(() => db.cards.where("deckId").equals(deckId).filter((c) => !c.deleted && !!c.lesson).toArray(), [deckId]);
  if (!deck || !cards) return null;
  const list = tickets(cards);
  const done = list.filter((t) => passed(t.cards)).length;
  // a ticket not passed yet, if there is one; never the one that is open
  const next = (but?: number) => {
    const open = list.filter((t) => t.ticket !== but);
    const fresh = open.filter((t) => !passed(t.cards));
    return pick(fresh.length ? fresh : open)?.ticket;
  };
  const lang = prefs.courseLang;
  // a course in one language (e.g. Kazakh) has nothing to switch
  const bilingual = list.some((t) => t.cards.some(translated));

  const current = ticket !== undefined ? list.find((t) => t.ticket === ticket) : undefined;
  if (current) {
    const goNext = () => {
      const n = next(current.ticket);
      if (n !== undefined) onTicket(n, "replace");
      window.scrollTo({ top: 0 });
    };
    return <Ticket key={current.ticket} n={current.ticket} cards={current.cards} lang={lang} bilingual={bilingual} total={list.length} onBack={onBack} onNext={list.length > 1 ? goNext : undefined} />;
  }

  return (
    <>
      <SubHead title={deck.name} note={`Пройдено ${done} из ${list.length} ${plural(list.length, "билета", "билетов", "билетов")}`} onBack={onBack}>
        {bilingual && <LangToggle />}
      </SubHead>
      <button className="btn primary topic-go" onClick={() => { const n = next(); if (n !== undefined) onTicket(n, "push"); }} disabled={!list.length}>
        Случайный билет
        <small>{done < list.length ? "из тех, что ещё не пройдены" : "все пройдены — можно повторить любой"}</small>
      </button>
      <button className="btn topic-go" onClick={onStudy}>Повторять карточками</button>
      <p className="note" style={{ marginTop: 10 }}>
        В каждом билете: ответы на вопросы, разбор задачи по шагам и похожая задача, чтобы решить самому.{bilingual && " Язык меняется кнопкой EN / RU."}
      </p>
      <div className="list-head"><span className="label">Билеты</span></div>
      <div className="list">
        {list.map((t) => (
          <button className="item plan-row ticket-row" key={t.ticket} onClick={() => onTicket(t.ticket, "push")}>
            <span>
              <b>Билет {t.ticket}{passed(t.cards) && <span className="ticket-done"> · пройден</span>}</b>
              <small>{t.cards.map((c) => inLang(c, lang).word).join(" · ")}</small>
            </span>
            <span className="chev" aria-hidden="true" />
          </button>
        ))}
      </div>
    </>
  );
}

function Ticket({ n, cards, lang, bilingual, total, onBack, onNext }: { n: number; cards: Card[]; lang: CourseLang; bilingual: boolean; total: number; onBack: () => void; onNext?: () => void }) {
  const { prefs, toast } = useUi();
  const done = passed(cards);
  const finish = async () => {
    for (const c of cards) if (c.state === "new") await answer(c, 2, prefs.algorithm);
    toast("Билет пройден. Его вопросы будут повторяться в карточках");
  };
  // a new ticket opens from its beginning
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.scrollIntoView({ block: "end" });
  }, []);
  let q = 0;
  return (
    <>
      <div ref={top} />
      <SubHead title={`Билет ${n}`} note={`из ${total}${done ? " · пройден" : ""}`} onBack={onBack}>
        {bilingual && <LangToggle />}
      </SubHead>
      <div className="lesson">
        {cards.map((c) => (c.lesson!.practice || c.lesson!.example
          ? <Task key={c.id} card={c} lesson={c.lesson!} lang={lang} onSolved={done ? undefined : finish} />
          : <Theory key={c.id} card={c} lesson={c.lesson!} lang={lang} label={`Вопрос ${++q}`} />))}
        <div className="lesson-end">
          {!done && <button className="btn primary" onClick={finish}>Билет пройден</button>}
          {onNext && <button className={`btn ${done ? "primary" : ""}`} onClick={onNext}>Следующий случайный билет</button>}
        </div>
      </div>
    </>
  );
}

const T = (t: { en: string; ru: string } | undefined, lang: CourseLang) => (t ? (lang === "ru" ? t.ru || t.en : t.en) : "");

function Theory({ card, lesson, lang, label }: { card: Card; lesson: Lesson; lang: CourseLang; label: string }) {
  const [open, setOpen] = useState(false);
  const c = inLang(card, lang);
  return (
    <section className="lesson-sec">
      <div className="label">{label}</div>
      <p className="lesson-q">{c.word}</p>
      {open ? (
        <>
          <div className="lesson-text">{c.translation}</div>
          {lesson.explain && <Block title="Простыми словами" text={T(lesson.explain, lang)} />}
        </>
      ) : (
        <button className="btn" onClick={() => setOpen(true)}>Показать ответ</button>
      )}
    </section>
  );
}

function Block({ title, text }: { title: string; text: string }) {
  return (
    <div className="lesson-block">
      <div className="label">{title}</div>
      <div className="lesson-text">{text}</div>
    </div>
  );
}

function Task({ card, lesson, lang, onSolved }: { card: Card; lesson: Lesson; lang: CourseLang; onSolved?: () => void }) {
  const c = inLang(card, lang);
  const p = lesson.practice;
  return (
    <section className="lesson-sec">
      <div className="label">Задача из билета</div>
      <p className="lesson-q">{c.word}</p>
      {lesson.explain && <Block title="Что к чему" text={T(lesson.explain, lang)} />}
      {lesson.example && <Block title="Решение по шагам" text={T(lesson.example, lang)} />}
      {c.translation && <div className="lesson-answer"><span className="label">Ответ</span><b>{c.translation}</b></div>}
      {p && <Practice practice={p} lang={lang} onSolved={onSolved} />}
    </section>
  );
}

function Practice({ practice, lang, onSolved }: { practice: NonNullable<Lesson["practice"]>; lang: CourseLang; onSolved?: () => void }) {
  const [given, setGiven] = useState<string[]>(() => practice.fields.map(() => ""));
  const [checked, setChecked] = useState<boolean[] | null>(null);
  const [solution, setSolution] = useState(false);
  const all = !!checked && checked.every(Boolean);
  const check = (e: React.FormEvent) => {
    e.preventDefault();
    const res = practice.fields.map((f, i) => checkNumber(given[i], f));
    setChecked(res);
    if (res.every(Boolean)) onSolved?.();
  };
  return (
    <form className="lesson-block practice" onSubmit={check}>
      <div className="label">Твоя очередь — похожая задача</div>
      <div className="lesson-text">{T(practice.task, lang)}</div>
      {practice.fields.map((f, i) => (
        <label className={`practice-field ${checked ? (checked[i] ? "right" : "wrong") : ""}`} key={i}>
          <span>{T(f.label, lang)}</span>
          <input
            inputMode="decimal"
            value={given[i]}
            onChange={(e) => { setGiven((g) => g.map((x, k) => (k === i ? e.target.value : x))); setChecked(null); }}
            placeholder="число"
            autoComplete="off"
          />
          {checked && <em>{checked[i] ? "верно" : "неверно"}</em>}
        </label>
      ))}
      <div className="btn-row">
        <button className="btn primary" type="submit" disabled={given.some((g) => !g.trim())}>Проверить</button>
        <button className="btn" type="button" onClick={() => setSolution((s) => !s)}>{solution ? "Скрыть решение" : "Показать решение"}</button>
      </div>
      {checked && <p className="note" role="status">{all ? "Всё верно." : "Есть ошибка. Проверьте вычисления или откройте решение."}</p>}
      {solution && <div className="lesson-text solution">{T(practice.solution, lang)}</div>}
    </form>
  );
}
