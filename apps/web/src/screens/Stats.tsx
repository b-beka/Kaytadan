import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { startOfDay } from "@kaytadan/core";
import { db } from "../lib/db";
import { plural } from "../lib/ui";
import { Friends } from "./Friends";
import { OPEN_ROOM_EVENT, Rooms } from "./Rooms";

const DAY = 86_400_000;
const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

type View = "me" | "friends" | "rooms";
const VIEWS: View[] = ["me", "friends", "rooms"];

/** Progress tab: the user's own numbers, friends and the rating, or rooms. */
export function Stats({ onLogin, onStudy }: { onLogin: () => void; onStudy: (deckId: string) => void }) {
  const read = () => {
    const v = sessionStorage.getItem("kaytadan-stats") as View;
    return VIEWS.includes(v) ? v : "me";
  };
  const [view, setView] = useState<View>(read);
  // a room link switches here while the tab is already open
  useEffect(() => {
    const on = () => setView(read());
    window.addEventListener(OPEN_ROOM_EVENT, on);
    return () => window.removeEventListener(OPEN_ROOM_EVENT, on);
  }, []);
  const pick = (v: View) => {
    setView(v);
    sessionStorage.setItem("kaytadan-stats", v);
  };
  return (
    <>
      <div className="scr-head"><h2>Прогресс</h2></div>
      <div className="seg" role="group" aria-label="Раздел" style={{ ["--n" as string]: 3, marginBottom: 14 }}>
        <button aria-pressed={view === "me"} onClick={() => pick("me")}>Мой</button>
        <button aria-pressed={view === "friends"} onClick={() => pick("friends")}>Друзья</button>
        <button aria-pressed={view === "rooms"} onClick={() => pick("rooms")}>Комнаты</button>
      </div>
      {view === "me" ? <MyStats /> : view === "friends" ? <Friends onLogin={onLogin} /> : <Rooms onLogin={onLogin} onStudy={onStudy} />}
    </>
  );
}

function MyStats() {
  const reviews = useLiveQuery(() => db.reviews.filter((r) => !r.deleted).toArray(), []);
  const cards = useLiveQuery(() => db.cards.toArray(), []);
  const decks = useLiveQuery(() => db.decks.toArray(), []);
  if (!reviews || !cards || !decks) return null;

  const liveDecks = new Set(decks.filter((d) => !d.deleted).map((d) => d.id));
  const live = cards.filter((c) => !c.deleted && liveDecks.has(c.deckId));
  const today = startOfDay(Date.now());

  const perDay = new Map<number, number>();
  for (const r of reviews) perDay.set(startOfDay(r.at), (perDay.get(startOfDay(r.at)) ?? 0) + 1);

  let streak = 0;
  for (let d = perDay.has(today) ? today : today - DAY; perDay.has(d); d = startOfDay(d - DAY / 2)) streak++;

  const month = reviews.filter((r) => r.at >= today - 30 * DAY);
  const accuracy = month.length ? Math.round((month.filter((r) => r.grade > 0).length / month.length) * 100) : null;
  const todayCount = perDay.get(today) ?? 0;

  // 15 weeks, columns = weeks, rows = Mon..Sun; the last column ends with today
  const weeks = 15;
  const mondayOffset = (new Date(today).getDay() + 6) % 7;
  const start = today - (weeks - 1) * 7 * DAY - mondayOffset * DAY;
  const max = Math.max(1, ...perDay.values());
  const cells = Array.from({ length: weeks * 7 }, (_, i) => {
    const day = startOfDay(start + i * DAY + DAY / 2);
    if (day > today) return { l: -1, day };
    const n = perDay.get(day) ?? 0;
    return { l: n ? Math.min(4, Math.ceil((n / max) * 4)) : 0, day, n };
  });

  const forecast = Array.from({ length: 7 }, (_, i) => {
    const from = today + (i + 1) * DAY, to = from + DAY;
    return { label: i === 0 ? "завтра" : WEEKDAYS[new Date(from).getDay()], n: live.filter((c) => c.state === "rev" && c.due >= from && c.due < to).length };
  });
  const fMax = Math.max(1, ...forecast.map((f) => f.n));

  const againCount = new Map<string, number>();
  for (const r of month) if (r.grade === 0) againCount.set(r.cardId, (againCount.get(r.cardId) ?? 0) + 1);
  const leeches = live
    .filter((c) => againCount.has(c.id))
    .sort((a, b) => (againCount.get(b.id) ?? 0) - (againCount.get(a.id) ?? 0))
    .slice(0, 10);
  const known = live.filter((c) => c.state === "rev").length;

  return (
    <>
      <div className="tiles">
        <div className="tile-stat"><b className="num">{streak}</b><span>{plural(streak, "день", "дня", "дней")} подряд</span></div>
        <div className="tile-stat"><b className="num">{live.length}</b><span>{plural(live.length, "слово", "слова", "слов")} · выучено {known}</span></div>
        <div className="tile-stat"><b className="num">{accuracy === null ? "—" : `${accuracy}%`}</b><span>вспомнили за 30 дней</span></div>
        <div className="tile-stat"><b className="num">{todayCount}</b><span>{plural(todayCount, "ответ", "ответа", "ответов")} сегодня</span></div>
      </div>
      <div className="block">
        <h3>Активность <small>15 недель</small></h3>
        <div className="heat" role="img" aria-label="Карта активности за 15 недель">
          {cells.map((c, i) => (
            <i key={i} data-l={c.l} style={c.l < 0 ? { visibility: "hidden" } : undefined} title={c.l >= 0 ? `${new Date(c.day).toLocaleDateString("ru-RU")}: ${c.n ?? 0}` : undefined} />
          ))}
        </div>
      </div>
      <div className="block">
        <h3>Прогноз повторений <small>карточек в день</small></h3>
        <div className="fc">
          {forecast.map((f, i) => (
            <div key={i}>
              <em className="num">{f.n}</em>
              <span style={{ height: `${(f.n / fMax) * 64}px` }} />
              <small>{f.label}</small>
            </div>
          ))}
        </div>
      </div>
      <div className="block">
        <h3>Трудные слова <small>чаще всего «Снова» за 30 дней</small></h3>
        {leeches.length ? (
          <div className="leech">
            {leeches.map((c) => (
              <span key={c.id}>{c.word} <span className="muted num">×{againCount.get(c.id)}</span></span>
            ))}
          </div>
        ) : (
          <p className="note">Пока нет — слова, которые вы забываете, появятся здесь.</p>
        )}
      </div>
    </>
  );
}
