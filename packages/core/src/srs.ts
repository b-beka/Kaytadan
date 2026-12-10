import type { Algorithm, Card, Grade, SrsFields } from "./types.ts";
import { scheduleFsrs } from "./fsrs.ts";

// SM-2 with Anki-style learning steps.
export const LEARN_STEPS_MIN = [1, 10];
export const RELEARN_STEP_MIN = 10;
export const GRADUATE_DAYS = 1;
export const EASY_DAYS = 4;
export const MIN_EASE = 1.3;
const MIN = 60_000;
const DAY = 86_400_000;

export function newSrs(now: number): SrsFields {
  return { state: "new", due: now, interval: 0, ease: 2.5, reps: 0, lapses: 0, step: 0 };
}

/** Returns the card's new SRS fields after answering with `grade` at `now`. */
export function schedule(card: SrsFields, grade: Grade, now: number, algorithm: Algorithm = "sm2"): SrsFields {
  if (algorithm === "fsrs") return scheduleFsrs(card, grade, now);
  return scheduleSm2(card, grade, now);
}

function scheduleSm2(card: SrsFields, grade: Grade, now: number): SrsFields {
  const next: SrsFields = { ...card, reps: card.reps + 1 };

  if (card.state === "rev") {
    if (grade === 0) {
      next.lapses = card.lapses + 1;
      next.ease = Math.max(MIN_EASE, card.ease - 0.2);
      next.interval = Math.max(1, Math.round(card.interval * 0.5));
      next.state = "learn";
      next.step = 0;
      next.due = now + RELEARN_STEP_MIN * MIN;
      return next;
    }
    // shown earlier than planned (before an exam): the next interval grows from the days that really passed
    const early = Math.max(0, Math.floor((card.due - now) / DAY));
    const factor = grade === 1 ? 1.2 : grade === 2 ? card.ease : card.ease * 1.3;
    if (grade === 1) next.ease = Math.max(MIN_EASE, card.ease - 0.15);
    if (grade === 3) next.ease = card.ease + 0.15;
    next.interval = early ? Math.max(card.interval, Math.round((card.interval - early) * factor)) : Math.max(card.interval + 1, Math.round(card.interval * factor));
    next.due = now + next.interval * DAY;
    return next;
  }

  // new or learning
  const relearning = card.interval > 0;
  const graduate = (days: number) => {
    next.state = "rev";
    next.step = 0;
    next.interval = relearning ? card.interval : days;
    next.due = now + next.interval * DAY;
    return next;
  };
  if (grade === 3) return graduate(EASY_DAYS);
  if (grade === 0) {
    next.state = "learn";
    next.step = 0;
    next.due = now + (relearning ? RELEARN_STEP_MIN : LEARN_STEPS_MIN[0]) * MIN;
    return next;
  }
  if (grade === 1) {
    next.state = "learn";
    const a = LEARN_STEPS_MIN[card.step] ?? LEARN_STEPS_MIN[0];
    const b = LEARN_STEPS_MIN[card.step + 1] ?? a * 1.5;
    next.due = now + Math.round((a + b) / 2) * MIN;
    return next;
  }
  // grade 2: next step or graduate
  const nextStep = card.step + 1;
  if (relearning || nextStep >= LEARN_STEPS_MIN.length) return graduate(GRADUATE_DAYS);
  next.state = "learn";
  next.step = nextStep;
  next.due = now + LEARN_STEPS_MIN[nextStep] * MIN;
  return next;
}

/** Minutes until the next show for each of the four grades. */
export function preview(card: SrsFields, now: number, algorithm: Algorithm = "sm2"): [number, number, number, number] {
  return ([0, 1, 2, 3] as Grade[]).map((g) => (schedule(card, g, now, algorithm).due - now) / MIN) as [
    number,
    number,
    number,
    number,
  ];
}

export function formatInterval(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} мин`;
  const days = minutes / 1440;
  if (days < 1) return `${Math.round(minutes / 60)} ч`;
  if (days < 30) return `${Math.round(days)} д`;
  if (days < 365) return `${Math.round(days / 30)} мес`;
  return `${(days / 365).toFixed(1).replace(".", ",")} г`;
}

export function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** How far ahead learning cards may be shown when nothing else is left (like Anki). */
export const LEARN_AHEAD_MS = 20 * MIN;

/**
 * Builds today's study queue: due learning cards, due reviews, then new cards up to the daily limit.
 * `newDoneToday` is how many new cards were already introduced today; `dueOf` can bring repetitions forward (see examPlan).
 */
export function buildQueue(cards: Card[], now: number, dailyNew: number, newDoneToday: number, dueOf: (c: Card) => number = (c) => c.due): Card[] {
  const endOfDay = startOfDay(now) + DAY;
  const live = cards.filter((c) => !c.deleted);
  const learn = live.filter((c) => c.state === "learn" && c.due <= now).sort((a, b) => a.due - b.due);
  const rev = live.filter((c) => c.state === "rev" && dueOf(c) < endOfDay).sort((a, b) => a.due - b.due);
  const fresh = live
    .filter((c) => c.state === "new")
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, Math.max(0, dailyNew - newDoneToday));
  const queue = [...learn, ...interleave(rev, fresh)];
  if (queue.length) return queue;
  return live
    .filter((c) => c.state === "learn" && c.due <= now + LEARN_AHEAD_MS)
    .sort((a, b) => a.due - b.due);
}

export function interleave<T>(a: T[], b: T[]): T[] {
  const out: T[] = [];
  const step = b.length ? Math.max(1, Math.floor(a.length / b.length)) : 0;
  let j = 0;
  a.forEach((x, i) => {
    out.push(x);
    if (step && (i + 1) % step === 0 && j < b.length) out.push(b[j++]);
  });
  while (j < b.length) out.push(b[j++]);
  return out;
}
