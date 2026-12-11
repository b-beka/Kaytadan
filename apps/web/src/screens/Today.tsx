import { useLiveQuery } from "dexie-react-hooks";
import { addDays, sessionMinutes, startOfDay, streaks, type DayLoad, type PracticeItem } from "@kaytadan/core";
import { examIn } from "../components/ExamSheet";
import { db } from "../lib/db";
import { grouped, groupScope } from "../lib/groups";
import { sumLoad, usePlan } from "../lib/plan";
import { practiceItems, useWeak } from "../lib/weak";
import { plural } from "../lib/ui";

const WEEK = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/** "8 новых · 16 повторить" — only the parts that are there */
export function loadText(l: DayLoad): string {
  return [
    l.fresh ? `${l.fresh} ${plural(l.fresh, "новая", "новые", "новых")}` : "",
    l.learn + l.rev ? `${l.learn + l.rev} повторить` : "",
  ].filter(Boolean).join(" · ");
}

interface Props {
  onStudy: (scope: string) => void;
  onTopic: (id: string) => void;
  onAdd: () => void;
  onTopics: () => void;
  onTest: () => void;
  onPractice: (items?: PracticeItem[]) => void;
  onStats: () => void;
}

/** The first screen: what to do today in all topics, one button to start. */
export function Today({ onStudy, onTopic, onAdd, onTopics, onTest, onPractice, onStats }: Props) {
  const plan = usePlan();
  const weak = useWeak();
  const date = new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
  const head = (
    <div className="scr-head">
      <h2>Сегодня</h2>
      <span className="muted today-date">{date}</span>
    </div>
  );
  if (!plan) return head;

  const { sum, today } = plan;
  const active = plan.topics.filter((t) => !t.deck.archived);
  if (!sum.total)
    return (
      <>
        {head}
        <div className="empty-state" style={{ height: "auto", paddingTop: 48 }}>
          <h3>Добавьте первый материал</h3>
          <p>Лекция, список слов или готовый тест: приложение сделает из них карточки и тест.</p>
          <button className="btn primary" onClick={onAdd}>Добавить материал</button>
          {active.length > 0 && <button className="btn" onClick={onTopics}>Мои темы</button>}
        </div>
      </>
    );

  const done = today.length;
  const right = today.filter((r) => r.grade > 0).length;
  const work = active.filter((t) => t.load.due > 0);
  const exams = active.filter((t) => t.exam && t.load.total).sort((a, b) => a.exam!.left - b.exam!.left);
  const hard = practiceItems((weak ?? []).map((w) => w.card), active.map((t) => t.deck)).slice(0, 20);
  const part = done + sum.due ? done / (done + sum.due) : 0;

  return (
    <>
      {head}
      <section className="block today-main">
        {sum.due > 0 ? (
          <>
            <div>
              <b className="today-n num">{sum.due} {plural(sum.due, "карточка", "карточки", "карточек")}</b>
              <span className="muted">примерно {sessionMinutes(sum)} мин · {loadText(sum)}</span>
            </div>
            {done > 0 && (
              <div className="today-done">
                <div className="progress" role="progressbar" aria-label="Сделано сегодня" aria-valuenow={Math.round(part * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <i style={{ width: `${part * 100}%` }} />
                </div>
                <span className="muted">Уже сделано: {done}</span>
              </div>
            )}
            <button className="btn primary" onClick={() => onStudy("all")}>{done ? "Продолжить занятие" : "Начать занятие"}</button>
          </>
        ) : (
          <>
            <div>
              <b className="today-n">На сегодня всё</b>
              <span className="muted">
                {done
                  ? `${done} ${plural(done, "ответ", "ответа", "ответов")}, вспомнили ${Math.round((right / done) * 100)}%`
                  : "Повторять пока нечего. Можно проверить себя или добавить новое."}
              </span>
            </div>
            <button className="btn primary" onClick={onAdd}>Добавить материал</button>
          </>
        )}
      </section>

      {exams.length > 0 && (
        <>
          <div className="label group-title">Экзамены</div>
          <div className="list">
            {grouped(exams, (t) => `${t.exam!.left}:${t.deck.group}`).map(({ name, items }) => {
              const { deck, exam } = items[0];
              const fresh = items.reduce((n, t) => n + t.exam!.fresh, 0);
              return (
                <button className="item plan-row" key={deck.id} onClick={() => (name ? onStudy(groupScope(name)) : onTopic(deck.id))}>
                  <span>
                    <b>{name ?? deck.name}</b>
                    <small className="num">
                      {fresh ? `Осталось ${fresh} ${plural(fresh, "новая", "новые", "новых")} из ${sumLoad(items).total}` : "Все карточки начаты, осталось повторять"}
                    </small>
                  </span>
                  <span className={`exam-in num ${exam!.left <= 3 ? "soon" : ""}`}>{examIn(exam!.left)}</span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {work.length > 0 && (
        <>
          <div className="label group-title">План по темам</div>
          <div className="list">
            {grouped(work).map(({ name, items }) => (
              <button className="item plan-row" key={items[0].deck.id} onClick={() => onStudy(name ? groupScope(name) : items[0].deck.id)}>
                <span>
                  <b>{name ?? items[0].deck.name}</b>
                  <small className="num">{loadText(sumLoad(items))}</small>
                </span>
                <span className="chev" aria-hidden="true" />
              </button>
            ))}
          </div>
        </>
      )}

      <div className="label group-title">Проверить себя</div>
      <div className="btn-row">
        <button className="btn" onClick={onTest}>Тест<small>с оценкой в конце</small></button>
        <button className="btn" onClick={() => onPractice()}>Тренировки<small>пары, диктант, заучивание</small></button>
      </div>
      {hard.length >= 2 && (
        <button className="btn weak-go" onClick={() => onPractice(hard)}>
          Слабые места<small>{hard.length} {plural(hard.length, "карточка, которую", "карточки, которые", "карточек, которые")} вы забываете</small>
        </button>
      )}

      <div className="label group-title">Неделя</div>
      <Week onStats={onStats} />
    </>
  );
}

/** Seven days of this week and the streak; opens the full statistics. */
function Week({ onStats }: { onStats: () => void }) {
  const days = useLiveQuery(async () => new Set((await db.reviews.filter((r) => !r.deleted).toArray()).map((r) => startOfDay(r.at))), []);
  const today = startOfDay(Date.now());
  const monday = addDays(today, -((new Date(today).getDay() + 6) % 7));
  const streak = days ? streaks(days, today).current : 0;
  return (
    <button className="banner week" onClick={onStats}>
      <span className="week-days">
        {WEEK.map((w, i) => {
          const d = addDays(monday, i);
          const on = !!days?.has(d);
          return (
            <span key={w} className={`${on ? "on" : ""} ${d === today ? "now" : ""}`} aria-label={`${w}: ${on ? "занимались" : d > today ? "впереди" : "без занятий"}`}>
              <i aria-hidden="true" />
              {w}
            </span>
          );
        })}
      </span>
      <span className="week-streak"><b className="num">{streak}</b><small>{plural(streak, "день", "дня", "дней")} подряд</small></span>
    </button>
  );
}
