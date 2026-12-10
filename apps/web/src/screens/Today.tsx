import { useLiveQuery } from "dexie-react-hooks";
import { sessionMinutes, startOfDay, type DayLoad } from "@kaytadan/core";
import { db } from "../lib/db";
import { usePlan } from "../lib/plan";
import { plural } from "../lib/ui";

const DAY = 86_400_000;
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
  onAdd: () => void;
  onTopics: () => void;
  onTest: () => void;
  onPractice: () => void;
  onStats: () => void;
}

/** The first screen: what to do today in all topics, one button to start. */
export function Today({ onStudy, onAdd, onTopics, onTest, onPractice, onStats }: Props) {
  const plan = usePlan();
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

      {work.length > 0 && (
        <>
          <div className="label group-title">План по темам</div>
          <div className="list">
            {work.map(({ deck, load }) => (
              <button className="item plan-row" key={deck.id} onClick={() => onStudy(deck.id)}>
                <span>
                  <b>{deck.name}</b>
                  <small className="num">{loadText(load)}</small>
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
        <button className="btn" onClick={onPractice}>Тренировки<small>пары, диктант, заучивание</small></button>
      </div>

      <div className="label group-title">Неделя</div>
      <Week onStats={onStats} />
    </>
  );
}

/** Seven days of this week and the streak; opens the full statistics. */
function Week({ onStats }: { onStats: () => void }) {
  const days = useLiveQuery(async () => new Set((await db.reviews.filter((r) => !r.deleted).toArray()).map((r) => startOfDay(r.at))), []);
  const today = startOfDay(Date.now());
  const monday = startOfDay(today - ((new Date(today).getDay() + 6) % 7) * DAY + DAY / 2);
  let streak = 0;
  if (days) for (let d = days.has(today) ? today : startOfDay(today - DAY / 2); days.has(d); d = startOfDay(d - DAY / 2)) streak++;
  return (
    <button className="banner week" onClick={onStats}>
      <span className="week-days">
        {WEEK.map((w, i) => {
          const d = startOfDay(monday + i * DAY + DAY / 2);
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
