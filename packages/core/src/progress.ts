// The learner's own numbers for the "Прогресс" page. Days are local calendar days (start-of-day timestamps).
import { startOfDay } from "./srs.ts";
import type { Card, Review } from "./types.ts";

/** The day `n` days away; goes through noon, so a clock change does not shift it. */
export const addDays = (day: number, n: number): number => {
  const d = new Date(day);
  return startOfDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12).getTime());
};

/** Days in a row with answers. Today without answers does not break the streak yet. */
export function streaks(days: ReadonlySet<number>, today: number): { current: number; best: number } {
  let current = 0;
  for (let d = days.has(today) ? today : addDays(today, -1); days.has(d); d = addDays(d, -1)) current++;
  let best = 0;
  for (const day of days) {
    if (days.has(addDays(day, -1))) continue; // not the first day of a run
    let n = 0;
    for (let d = day; days.has(d); d = addDays(d, 1)) n++;
    best = Math.max(best, n);
  }
  return { current, best };
}

/** From this interval on a card counts as known well. */
export const STRONG_DAYS = 21;

export interface Stages { fresh: number; learning: number; young: number; strong: number; total: number }

/** How far the cards have come: not started → being learned → repeated after days → after three weeks or more. */
export function cardStages(cards: readonly Card[]): Stages {
  const s: Stages = { fresh: 0, learning: 0, young: 0, strong: 0, total: 0 };
  for (const c of cards) {
    if (c.deleted) continue;
    s.total++;
    if (c.state === "new") s.fresh++;
    else if (c.state === "learn") s.learning++;
    else if (c.interval >= STRONG_DAYS) s.strong++;
    else s.young++;
  }
  return s;
}

/** Fewer repetitions than this say nothing about memory. */
export const MIN_RECALL = 10;

/** Share of repetitions that were remembered. The first days with a new card do not count: it is still being learned then. */
export function recall(reviews: readonly Review[], from: number): { answers: number; percent: number | null } {
  const rev = reviews.filter((r) => !r.deleted && r.at >= from && r.state === "rev");
  const ok = rev.filter((r) => r.grade > 0).length;
  return { answers: rev.length, percent: rev.length >= MIN_RECALL ? Math.round((ok / rev.length) * 100) : null };
}

/** Repetitions per day starting with today; today matches the "Сегодня" page and includes everything overdue. `dueOf`: see examPlan. */
export function repeatPlan(cards: readonly Card[], now: number, days = 7, dueOf: (c: Card) => number = (c) => c.due): { day: number; n: number }[] {
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const live = cards.filter((c) => !c.deleted && c.state !== "new");
  const out = [{ day: today, n: live.filter((c) => (c.state === "learn" ? c.due <= now : dueOf(c) < tomorrow)).length }];
  for (let i = 1; i < days; i++) {
    const day = addDays(today, i), end = addDays(today, i + 1);
    out.push({ day, n: live.filter((c) => dueOf(c) >= day && dueOf(c) < end).length });
  }
  return out;
}

/** Colour step of a day on the activity map. Fixed steps: one record day does not make the others look empty. */
export const activityLevel = (answers: number): 0 | 1 | 2 | 3 | 4 =>
  answers <= 0 ? 0 : answers < 15 ? 1 : answers < 40 ? 2 : answers < 80 ? 3 : 4;
