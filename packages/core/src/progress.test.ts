import { describe, expect, it } from "vitest";
import { activityLevel, addDays, cardStages, dayLoad, hardCards, makeCard, recall, repeatPlan, startOfDay, streaks, type Card, type Review } from "./index.ts";

const now = new Date(2026, 11, 10, 23, 30).getTime();
const today = startOfDay(now);
const at = (days: number, h = 12) => addDays(today, days) + h * 3600_000;
let n = 0;
const card = (patch: Partial<Card> = {}): Card => ({ ...makeCard("d", { word: `w${n}`, translation: "t" }, now), id: `c${n++}`, ...patch });
const review = (patch: Partial<Review> = {}): Review => ({ id: `r${n++}`, cardId: "x", deckId: "d", grade: 2, at: now, interval: 1, ease: 2.5, state: "rev", ...patch });

describe("progress", () => {
  it("streak: today may still be empty, the record is kept", () => {
    const days = (...l: number[]) => new Set(l.map((d) => addDays(today, d)));
    expect(streaks(days(0, -1, -2), today)).toEqual({ current: 3, best: 3 });
    expect(streaks(days(-1, -2), today)).toEqual({ current: 2, best: 2 });
    expect(streaks(days(0, -5, -6, -7, -8), today)).toEqual({ current: 1, best: 4 });
    expect(streaks(days(-2), today)).toEqual({ current: 0, best: 1 });
    expect(streaks(new Set(), today)).toEqual({ current: 0, best: 0 });
  });

  it("stages add up to the total", () => {
    const s = cardStages([card(), card({ state: "learn" }), card({ state: "rev", interval: 3 }), card({ state: "rev", interval: 21 }), card({ deleted: true })]);
    expect(s).toEqual({ fresh: 1, learning: 1, young: 1, strong: 1, total: 4 });
  });

  it("recall counts repetitions only and needs enough of them", () => {
    const rev = Array.from({ length: 10 }, (_, i) => review({ grade: i < 2 ? 0 : 2 }));
    const first = Array.from({ length: 30 }, () => review({ state: "new", grade: 0 }));
    expect(recall([...rev, ...first, review({ deleted: true, grade: 0 })], today)).toEqual({ answers: 10, percent: 80 });
    expect(recall(rev.slice(0, 9), today).percent).toBeNull();
    expect(recall(rev, addDays(today, 1)).answers).toBe(0);
  });

  it("the plan starts with today, has overdue cards in it and matches the Today page", () => {
    const cards = [
      card({ state: "rev", due: at(-3) }), card({ state: "rev", due: at(0, 1) }), card({ state: "learn", due: now - 1 }),
      card({ state: "rev", due: at(1, 0) }), card({ state: "rev", due: at(1, 23) }), card({ state: "learn", due: at(1, 0) + 60_000 }),
      card({ state: "rev", due: at(6) }), card({ state: "rev", due: at(7) }), card(), card({ state: "rev", due: at(1), deleted: true }),
    ];
    const plan = repeatPlan(cards, now);
    expect(plan.map((p) => p.n)).toEqual([3, 3, 0, 0, 0, 0, 1]);
    expect(plan[0].day).toBe(today);
    const l = dayLoad(cards, now, 10, 0);
    expect(plan[0].n).toBe(l.learn + l.rev);
  });

  it("activity steps are fixed", () => {
    expect([0, 1, 14, 15, 40, 80, 500].map(activityLevel)).toEqual([0, 1, 1, 2, 3, 4, 4]);
  });

  it("hard cards: forgotten twice or more, first showings do not count", () => {
    const a = card(), b = card(), c = card();
    const miss = (x: Card, k: number, patch: Partial<Review> = {}) => Array.from({ length: k }, () => review({ cardId: x.id, grade: 0, ...patch }));
    const list = hardCards([a, b, c], [...miss(a, 2), ...miss(b, 3), ...miss(c, 1), ...miss(c, 5, { state: "new" }), ...miss(a, 4, { at: at(-40) })], addDays(today, -30));
    expect(list.map((x) => [x.card.id, x.misses])).toEqual([[b.id, 3], [a.id, 2]]);
  });
});
