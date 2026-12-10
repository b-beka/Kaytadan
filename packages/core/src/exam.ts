// A topic with an exam date. Nothing is written into the cards: the date only changes what is due,
// so it can be moved or removed at any time and the normal schedule is back.
import { startOfDay } from "./srs.ts";
import type { Card } from "./types.ts";

const DAY = 86_400_000;

/** "2026-12-20" → the start of that day here; undefined for anything else. */
export function examStart(date: string | undefined): number | undefined {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date ?? "");
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d.getTime() : undefined;
}

/** Calendar days until the exam: 0 = today, negative = it has passed. Rounding hides clock changes. */
export function daysLeft(date: string | undefined, now: number): number | undefined {
  const at = examStart(date);
  return at === undefined ? undefined : Math.round((at - startOfDay(now)) / DAY);
}

export interface ExamPlan {
  /** days until the exam, 0 = today */
  left: number;
  /** every card is gone over once more during this many days before the exam */
  final: number;
  /** new cards for today, the ones already taken today included */
  perDay: number;
  /** new cards not started yet */
  fresh: number;
  /** days it takes to start all of them */
  freshDays: number;
  /** when the card comes up: its own time, or earlier for the last round before the exam */
  due: (c: Card) => number;
}

/** When a card was last answered. SM-2 does not store it, but its interval gives it away. */
const lastSeen = (c: Card) => c.lastReview ?? c.due - c.interval * DAY;

/** Always the same number for a card, so its day in the last round does not jump around. */
function spread(id: string, n: number): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  return h % n;
}

/**
 * How to study a topic so that it is ready by the exam: new cards are divided between the days that are
 * left (keeping the last ones for repetition), then every card comes up once more just before the exam.
 * Undefined without an exam ahead.
 */
export function examPlan(cards: readonly Card[], now: number, date: string | undefined, dailyNew: number, newDone: number): ExamPlan | undefined {
  const left = daysLeft(date, now);
  if (left === undefined || left < 0) return undefined;
  const live = cards.filter((c) => !c.deleted);
  const fresh = live.filter((c) => c.state === "new").length;
  // about 30 cards a day for the last round, between two days and a week
  const final = Math.min(7, Math.max(2, Math.ceil(live.length / 30)));
  const newDays = Math.max(1, left - Math.min(final, Math.floor(left / 3)));
  // on the day of the exam it is too late to push new cards
  const perDay = left === 0 ? dailyNew : Math.max(dailyNew, Math.ceil((fresh + newDone) / newDays));
  const day = new Date(examStart(date)!);
  const start = (n: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() - final + n).getTime();
  const from = start(0);
  return {
    left, final, perDay, fresh,
    freshDays: perDay ? Math.ceil(fresh / perDay) : 0,
    due: (c) => (c.state === "rev" && lastSeen(c) < from ? Math.min(c.due, start(spread(c.id, final))) : c.due),
  };
}
