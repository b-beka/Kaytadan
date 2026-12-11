import { examPlan, type ExamPlan } from "./exam.ts";
import { buildQueue, interleave, startOfDay } from "./srs.ts";
import type { Card } from "./types.ts";

/** What one topic asks for today. `due` is the sum of the three kinds. */
export interface DayLoad {
  total: number;
  fresh: number;
  learn: number;
  rev: number;
  due: number;
  /** cards already in long-term repetition */
  known: number;
}

/** Counts today's work in one topic. `newDone`: new cards already introduced in it today; `exam`: its plan when there is an exam ahead. */
export function dayLoad(cards: Card[], now: number, dailyNew: number, newDone: number, exam?: ExamPlan): DayLoad {
  const endOfDay = startOfDay(now) + 86_400_000;
  const l: DayLoad = { total: 0, fresh: 0, learn: 0, rev: 0, due: 0, known: 0 };
  for (const c of cards) {
    if (c.deleted) continue;
    l.total++;
    if (c.state === "new") l.fresh++;
    else if (c.state === "learn") l.learn += c.due <= now ? 1 : 0;
    else {
      l.known++;
      if ((exam ? exam.due(c) : c.due) < endOfDay) l.rev++;
    }
  }
  l.fresh = Math.min(l.fresh, Math.max(0, (exam?.perDay ?? dailyNew) - newDone));
  l.due = l.fresh + l.learn + l.rev;
  return l;
}

/**
 * One study queue over several topics. Each topic keeps its own daily limit of new cards (larger when its exam is close);
 * cards being learned come first, then repetitions with new cards mixed in.
 * With a single topic the result is the same as buildQueue. "only" keeps the queue to the cards of one session.
 */
export function mixedQueue(topics: { cards: Card[]; newDone: number; exam?: string }[], now: number, dailyNew: number, only?: ReadonlySet<string>): Card[] {
  const all = topics.flatMap((t) => {
    const exam = examPlan(t.cards, now, t.exam, dailyNew, t.newDone);
    return buildQueue(only ? t.cards.filter((c) => only.has(c.id)) : t.cards, now, exam?.perDay ?? dailyNew, t.newDone, exam?.due);
  });
  const byDue = (a: Card, b: Card) => a.due - b.due;
  const learn = all.filter((c) => c.state === "learn" && c.due <= now).sort(byDue);
  const rev = all.filter((c) => c.state === "rev").sort(byDue);
  const queue = [...learn, ...interleave(rev, all.filter((c) => c.state === "new"))];
  // only cards that come up a few minutes later are left: show them early, like buildQueue does
  return queue.length ? queue : all.sort(byDue);
}

/** Rough length of a session in minutes: a new card is shown several times, a repetition once. */
export const sessionMinutes = (l: Pick<DayLoad, "fresh" | "learn" | "rev">): number =>
  Math.max(1, Math.round((l.fresh * 25 + (l.learn + l.rev) * 8) / 60));
