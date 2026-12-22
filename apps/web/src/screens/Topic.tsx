import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { daysLeft, inLang, isTestTopic, tickets, type Card, type Deck } from "@kaytadan/core";
import { db, updateDeck } from "../lib/db";
import { useDocs } from "../lib/docs";
import { usePlan } from "../lib/plan";
import { readRun } from "../lib/testRun";
import { useWeak } from "../lib/weak";
import { plural, useUi } from "../lib/ui";
import { IconMore, IconPlus, IconSearch } from "../components/Icons";
import { examDate, examIn } from "../components/ExamSheet";
import { SubHead } from "../components/SubHead";
import { loadText } from "./Today";

const PAGE = 50;
const STATE = { new: "новая", learn: "изучается", rev: "на повторении" } as const;

interface Props {
  deckId: string;
  onBack: () => void;
  onStudy: () => void;
  onTest: () => void;
  onPractice: () => void;
  onAdd: () => void;
  onEditTopic: (deck: Deck) => void;
  onEditCard: (card: Card) => void;
  onOpenDoc: (id: string) => void;
  onExam: (deck: Deck) => void;
  onWeak: () => void;
  onCourse: () => void;
}

/** One topic: what is due, ways to study it, and every card in it. */
export function Topic({ deckId, onBack, onStudy, onTest, onPractice, onAdd, onEditTopic, onEditCard, onOpenDoc, onExam, onWeak, onCourse }: Props) {
  const { prefs } = useUi();
  const plan = usePlan();
  const cards = useLiveQuery(() => db.cards.where("deckId").equals(deckId).filter((c) => !c.deleted).sortBy("createdAt"), [deckId]);
  const docs = useDocs(deckId);
  const weak = useWeak(deckId);
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const topic = plan?.topics.find((t) => t.deck.id === deckId);
  // deleted here or on another device: there is nothing to show any more
  const gone = !!plan && !topic;
  useEffect(() => {
    if (gone) onBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);
  if (!topic || !cards || !docs) return null;

  const { deck, load, exam } = topic;
  const examText = exam
    ? [examIn(exam.left), exam.fresh > 0 && (exam.left > 0 && exam.freshDays > 1 ? `по ${exam.perDay} ${plural(exam.perDay, "новой", "новых", "новых")} в день` : `осталось ${exam.fresh} ${plural(exam.fresh, "новая", "новые", "новых")}`)].filter(Boolean).join(" · ")
    : (daysLeft(deck.exam, Date.now()) ?? 0) < 0 ? "прошёл, расписание снова обычное" : "укажите, и план подстроится";
  const find = q.trim().toLowerCase();
  const found = find ? cards.filter((c) => `${c.word}\n${c.translation ?? ""}`.toLowerCase().includes(find)) : cards;
  const known = load.total ? Math.round((load.known / load.total) * 100) : 0;
  const course = tickets(cards);
  const coursePassed = course.filter((t) => t.cards.every((c) => c.state !== "new")).length;
  // questions with their own options are learned by testing, so the test comes first there
  const test = !course.length && isTestTopic(cards);
  const met = cards.filter((c) => c.state !== "new").length;
  const run = test ? readRun([deckId]) : null;
  const testable = cards.filter((c) => c.translation?.trim()).length >= 2;

  const addBtn = <button className="link-btn add" onClick={onAdd}><IconPlus width={14} height={14} />Добавить</button>;
  const materials = docs.length > 0 && (
    <>
      <div className="list-head">
        <span className="label">Материалы</span>
        {addBtn}
      </div>
      <div className="list">
        {docs.map(({ doc, cards: n, summary }) => (
          <button className="item plan-row" key={doc.id} onClick={() => onOpenDoc(doc.id)}>
            <span>
              <b>{doc.name}</b>
              <small className="num">
                {[
                  n ? `${n} ${plural(n, "карточка", "карточки", "карточек")}` : "карточек пока нет",
                  summary && "конспект",
                  doc.parts > 1 && `${doc.parts} ${plural(doc.parts, "часть", "части", "частей")}`,
                ].filter(Boolean).join(" · ")}
              </small>
            </span>
            <span className="chev" aria-hidden="true" />
          </button>
        ))}
      </div>
    </>
  );

  return (
    <>
      <SubHead
        title={deck.name}
        note={test ? `${load.total} ${plural(load.total, "вопрос", "вопроса", "вопросов")} · отвечено ${met}` : load.total ? `${load.total} ${plural(load.total, "карточка", "карточки", "карточек")} · выучено ${known}%` : docs.length ? "Карточек пока нет" : "Пока пусто"}
        onBack={onBack}
      >
        <button className="icon-btn" onClick={() => onEditTopic(deck)} aria-label="Изменить или удалить тему" title="Изменить или удалить тему">
          <IconMore />
        </button>
      </SubHead>

      {deck.archived && (
        <div className="set" style={{ marginBottom: 14 }}>
          <div className="set-row">
            <span><b>Тема в архиве</b><small>Её карточек нет в плане на день</small></span>
            <button className="link" onClick={() => updateDeck(deck.id, { archived: false })}>Вернуть</button>
          </div>
        </div>
      )}

      {cards.length > 0 ? (
        <>
          {!deck.archived && course.length > 0 && (
            <button className="btn primary topic-go" onClick={onCourse}>
              Курс по билетам
              <small className="num">пройдено {coursePassed} из {course.length} · объяснения, разборы, задачи</small>
            </button>
          )}
          {!deck.archived && test && (
            <>
              <button className="btn primary topic-go" onClick={onTest}>
                {run && run.i < run.order.length ? "Продолжить тест" : "Пройти тест"}
                <small className="num">{run && run.i < run.order.length ? `вопрос ${run.i + 1} из ${run.order.length}` : "с оценкой и разбором ошибок"}</small>
              </button>
              <div className="btn-row">
                <button className="btn" onClick={onStudy}>По плану<small className="num">{load.due ? loadText(load) : "на сегодня всё сделано"}</small></button>
                <button className="btn" onClick={onPractice}>Тренировки<small>выбывание, пары, диктант</small></button>
              </div>
            </>
          )}
          {!deck.archived && !test && (
            <button className={`btn ${course.length ? "" : "primary"} topic-go`} onClick={onStudy}>
              {load.due ? "Учить" : "Открыть карточки"}
              <small className="num">{load.due ? loadText(load) : "на сегодня всё сделано"}</small>
            </button>
          )}
          {!deck.archived && !test && testable && (
            <div className="btn-row">
              <button className="btn" onClick={onTest}>Тест</button>
              <button className="btn" onClick={onPractice}>Тренировки</button>
            </div>
          )}
          {!deck.archived && (
            <div className="list topic-more">
              <button className="item plan-row" onClick={() => onExam(deck)}>
                <span>
                  <b>{deck.exam ? `Экзамен ${examDate(deck.exam)}` : "Дата экзамена"}</b>
                  <small className="num">{examText}</small>
                </span>
                <span className="chev" aria-hidden="true" />
              </button>
              {!!weak?.length && (
                <button className="item plan-row" onClick={onWeak}>
                  <span>
                    <b>Слабые места</b>
                    <small className="num">{weak.length} {plural(weak.length, "карточка забывается", "карточки забываются", "карточек забываются")}</small>
                  </span>
                  <span className="chev" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {materials}
          <div className="list-head">
            <span className="label">{test ? "Вопросы" : "Карточки"}</span>
            {!docs.length && addBtn}
          </div>
          {cards.length > 8 && (
            <label className="search">
              <IconSearch />
              <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} placeholder={test ? "Поиск по вопросам" : "Поиск по карточкам"} aria-label={test ? "Поиск по вопросам" : "Поиск по карточкам"} />
            </label>
          )}
          <div className="list">
            {found.slice(0, shown).map((c) => (
              <button className="item card-row" key={c.id} onClick={() => onEditCard(c)}>
                <i className={`dot ${c.state}`} title={STATE[c.state]} />
                <span>
                  <b>{inLang(c, prefs.courseLang).word}</b>
                  <small>{inLang(c, prefs.courseLang).translation || "без ответа"}</small>
                </span>
                <span className="sr-only">{STATE[c.state]}</span>
              </button>
            ))}
            {!found.length && <p className="note" style={{ textAlign: "center", padding: "20px 0" }}>Ничего не нашлось</p>}
          </div>
          {found.length > shown && (
            <button className="btn" style={{ width: "100%", marginTop: 10, minHeight: 44 }} onClick={() => setShown((n) => n + PAGE * 2)}>
              Показать ещё · {found.length - shown}
            </button>
          )}
        </>
      ) : materials ? (
        <>
          {materials}
          <p className="hint-line">Откройте материал, чтобы сделать из него карточки или вопросы.</p>
        </>
      ) : (
        <div className="empty-state" style={{ height: "auto", paddingTop: 40 }}>
          <h3>В теме пока пусто</h3>
          <p>Загрузите лекцию, список слов или готовый тест либо впишите карточки сами.</p>
          <button className="btn primary" onClick={onAdd}>Добавить материал</button>
        </div>
      )}
    </>
  );
}
