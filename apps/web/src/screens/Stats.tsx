import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { activityLevel, addDays, cardStages, examPlan, recall, repeatPlan, startOfDay, streaks, weakCards, type Card, type PracticeItem, type Stages } from "@kaytadan/core";
import { db } from "../lib/db";
import { useNow } from "../lib/plan";
import { plural } from "../lib/ui";
import { practiceItems, weakText } from "../lib/weak";

const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const WEEKS = 15;
const answers = (n: number) => `${n} ${plural(n, "ответ", "ответа", "ответов")}`;

const STAGES: { key: keyof Omit<Stages, "total">; title: string; text: string }[] = [
  { key: "strong", title: "Знаю хорошо", text: "повторение раз в 3 недели и реже" },
  { key: "young", title: "Закрепляю", text: "повторение через несколько дней" },
  { key: "learning", title: "Учу сейчас", text: "вернутся через несколько минут" },
  { key: "fresh", title: "Новые", text: "ещё не показывались" },
];

function recallText(percent: number): string {
  if (percent >= 95) return "Отличная память. Можно добавлять больше новых карточек в день.";
  if (percent >= 80) return "Хороший результат: расписание вам подходит.";
  return "Многое забывается. Попробуйте меньше новых карточек в день, это меняется в разделе «Учёба».";
}

interface Props { onEditCard: (card: Card) => void; onPractice: (items: PracticeItem[]) => void }

/** The user's own numbers: streak, how well cards are known, memory, the coming week, activity, difficult cards. */
export function MyStats({ onEditCard, onPractice }: Props) {
  const now = useNow();
  const [picked, setPicked] = useState<number | null>(null);
  const reviews = useLiveQuery(() => db.reviews.filter((r) => !r.deleted).toArray(), []);
  const cards = useLiveQuery(() => db.cards.filter((c) => !c.deleted).toArray(), []);
  const decks = useLiveQuery(() => db.decks.filter((d) => !d.deleted).toArray(), []);
  if (!reviews || !cards || !decks) return null;

  const deckOf = new Map(decks.map((d) => [d.id, d]));
  const live = cards.filter((c) => deckOf.has(c.deckId));
  // archived topics are not studied, so they are not in the plan either
  const active = live.filter((c) => !deckOf.get(c.deckId)!.archived);
  const today = startOfDay(now);
  const monthAgo = addDays(today, -30);

  const perDay = new Map<number, number>();
  for (const r of reviews) {
    const d = startOfDay(r.at);
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
  }
  const todayCount = perDay.get(today) ?? 0;
  const week = Array.from({ length: 7 }, (_, i) => perDay.get(addDays(today, -i)) ?? 0).reduce((a, b) => a + b, 0);
  const streak = streaks(new Set(perDay.keys()), today);
  const stages = cardStages(live);
  const memory = recall(reviews, monthAgo);

  // topics with an exam ahead bring some repetitions forward
  const exams = new Map(decks.filter((d) => d.exam).map((d) => [d.id, examPlan(active.filter((c) => c.deckId === d.id), now, d.exam, 0, 0)]));
  const plan = repeatPlan(active, now, 7, (c) => exams.get(c.deckId)?.due(c) ?? c.due);
  const planMax = Math.max(1, ...plan.map((p) => p.n));
  const later = plan.slice(1).reduce((a, p) => a + p.n, 0);

  // columns are weeks, rows Mon..Sun; the last column is this week
  const monday = addDays(today, -((new Date(today).getDay() + 6) % 7));
  const start = addDays(monday, -(WEEKS - 1) * 7);
  const days = Array.from({ length: WEEKS * 7 }, (_, i) => addDays(start, i));
  const studied = days.filter((d) => perDay.has(d)).length;
  // a month is named over the first week that starts in it (the first column only when there is room for the name)
  const months = Array.from({ length: WEEKS }, (_, w) => {
    const m = new Date(days[w * 7]).getMonth();
    const next = (k: number) => (w + k < WEEKS ? new Date(days[(w + k) * 7]).getMonth() : m);
    if (w === 0) return next(1) === m && next(2) === m ? m : null;
    return m !== new Date(days[(w - 1) * 7]).getMonth() ? m : null;
  });
  const monthName = (m: number) => new Date(2026, m, 1).toLocaleDateString("ru-RU", { month: "short" }).replace(".", "");

  const weak = weakCards(active, reviews, monthAgo);
  const practice = practiceItems(weak.map((w) => w.card), decks).slice(0, 20);

  return (
    <div className="stats">
      <div className="tiles">
        <div className="tile-stat">
          <b className="num">{streak.current}</b>
          <span>{plural(streak.current, "день", "дня", "дней")} подряд</span>
          <small>{streak.current > 0 && !todayCount ? "Позанимайтесь сегодня, чтобы продолжить" : `Лучшая серия: ${streak.best}`}</small>
        </div>
        <div className="tile-stat">
          <b className="num">{todayCount}</b>
          <span>{plural(todayCount, "ответ", "ответа", "ответов")} сегодня</span>
          <small>За 7 дней: {week}</small>
        </div>
      </div>

      <section className="block">
        <h3>Карточки <small className="num">всего {stages.total}</small></h3>
        {stages.total > 0 && (
          <div className="stage-bar" aria-hidden="true">
            {STAGES.map((s) => stages[s.key] > 0 && <i key={s.key} data-s={s.key} style={{ flexGrow: stages[s.key] }} />)}
          </div>
        )}
        <ul className="stages">
          {STAGES.map((s) => (
            <li key={s.key}>
              <i data-s={s.key} aria-hidden="true" />
              <span>{s.title}<small>{s.text}</small></span>
              <b className="num">{stages[s.key]}</b>
            </li>
          ))}
        </ul>
      </section>

      <section className="block">
        <h3>Память <small>за 30 дней</small></h3>
        {memory.percent === null ? (
          <p className="note">Покажу, сколько вы вспоминаете, когда наберётся 10 повторений. Пока их {memory.answers}. Первое знакомство со словом не считается.</p>
        ) : (
          <div className="recall">
            <b className="num">{memory.percent}%</b>
            <p>Столько карточек вы вспомнили при повторении. {recallText(memory.percent)}</p>
          </div>
        )}
      </section>

      <section className="block">
        <h3>План повторений <small>7 дней</small></h3>
        <p className="note">
          {plan[0].n + later === 0
            ? "На ближайшую неделю повторений пока нет. Они появятся, когда вы выучите первые карточки."
            : <>{plan[0].n ? `Сегодня осталось ${plan[0].n}` : "На сегодня всё повторено"}, {later ? `в следующие 6 дней ещё ${later}` : "дальше на этой неделе пока пусто"}. Новые карточки сюда не входят.</>}
        </p>
        {plan[0].n + later > 0 && (
          <div className="fc">
            {plan.map((p, i) => (
              <div key={p.day} className={i === 0 ? "now" : undefined}>
                <em className="num">{p.n}</em>
                <span style={{ height: `${(p.n / planMax) * 64}px` }} />
                <small>{i === 0 ? "сегодня" : WEEKDAYS[new Date(p.day).getDay()]}</small>
                <small className="num">{new Date(p.day).getDate()}</small>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="block">
        <h3>Активность <small>{WEEKS} недель</small></h3>
        <div className="heat-wrap">
          <div className="heat-months" aria-hidden="true">{months.map((m, i) => <span key={i}>{m === null ? "" : monthName(m)}</span>)}</div>
          <div className="heat-days" aria-hidden="true"><span>пн</span><span /><span>ср</span><span /><span>пт</span><span /><span>вс</span></div>
          <div className="heat" role="img" aria-label={`За ${WEEKS} недель вы занимались ${studied} ${plural(studied, "день", "дня", "дней")}`}>
            {days.map((d) => (
              <i
                key={d}
                data-l={activityLevel(perDay.get(d) ?? 0)}
                className={`${d === picked ? "on" : ""} ${d === today ? "now" : ""}`}
                style={d > today ? { visibility: "hidden" } : undefined}
                onClick={() => setPicked(d === picked ? null : d)}
              />
            ))}
          </div>
        </div>
        <div className="heat-foot">
          <span aria-live="polite">
            {picked !== null
              ? `${new Date(picked).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}: ${perDay.has(picked) ? answers(perDay.get(picked)!) : "без занятий"}`
              : `Занимались ${studied} ${plural(studied, "день", "дня", "дней")}. Нажмите на квадрат`}
          </span>
          <span className="heat-key" aria-hidden="true">меньше {[0, 1, 2, 3, 4].map((l) => <i key={l} data-l={l} />)} больше</span>
        </div>
      </section>

      <section className="block">
        <h3>Слабые места <small>за 30 дней</small></h3>
        {weak.length ? (
          <>
            <div className="weak-list">
              {weak.slice(0, 10).map((w) => (
                <button key={w.card.id} onClick={() => onEditCard(w.card)}>
                  <span><b>{w.card.word}</b><small>{w.card.translation || "без перевода"}</small></span>
                  <span className="muted num">{weakText(w)}</span>
                </button>
              ))}
            </div>
            {practice.length >= 2 && <button className="btn" onClick={() => onPractice(practice)}>Потренировать</button>}
          </>
        ) : (
          <p className="note">Пока нет. Здесь появятся карточки, которые вы забыли при повторении или не ответили в тесте.</p>
        )}
      </section>
    </div>
  );
}
