import { describe, expect, it } from "vitest";
import { addDays, dayLoad, daysLeft, examPlan, examStart, isValidRecord, makeCard, mergeCard, mixedQueue, repeatPlan, schedule, startOfDay, touchCard, weakCards, weakPlaces, type Card, type Review } from "./index.ts";

const now = new Date(2026, 11, 10, 9, 0).getTime();
const today = startOfDay(now);
const iso = (n: number) => {
  const d = new Date(addDays(today, n));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
let n = 0;
const card = (patch: Partial<Card> = {}): Card => ({ ...makeCard("d", { word: `w${n}`, translation: "t" }, now), id: `card-${n++}`, ...patch });
const many = (k: number, patch: Partial<Card> = {}) => Array.from({ length: k }, () => card(patch));
/** answered five days ago, next time in a month */
const known = { state: "rev" as const, interval: 35, lastReview: addDays(today, -5), due: addDays(today, 30) };

describe("exam date", () => {
  it("reads only real dates and counts calendar days", () => {
    expect(examStart("2026-12-20")).toBe(new Date(2026, 11, 20).getTime());
    expect(examStart("2026-02-30")).toBeUndefined();
    expect(examStart("завтра")).toBeUndefined();
    expect(daysLeft(iso(0), now)).toBe(0);
    expect(daysLeft(iso(1), addDays(today, 1) - 1)).toBe(1);
    expect(daysLeft(iso(-2), now)).toBe(-2);
    // over a clock change
    expect(daysLeft("2026-03-30", new Date(2026, 2, 20, 23).getTime())).toBe(10);
  });

  it("divides new cards between the days and keeps the last ones for repetition", () => {
    const p = examPlan(many(90), now, iso(12), 5, 0)!;
    expect(p).toMatchObject({ left: 12, final: 3, perDay: 10, fresh: 90, freshDays: 9 });
    // the number stays the same while today's cards are being done
    expect(examPlan(many(86), now, iso(12), 5, 4)!.perDay).toBe(10);
    // never fewer than the user's own setting
    expect(examPlan(many(9), now, iso(12), 5, 0)!.perDay).toBe(5);
    expect(examPlan(many(40), now, iso(1), 5, 0)!.perDay).toBe(40);
    expect(examPlan(many(40), now, iso(0), 5, 0)!.perDay).toBe(5);
    expect(examPlan(many(40), now, iso(-1), 5, 0)).toBeUndefined();
    expect(examPlan(many(40), now, undefined, 5, 0)).toBeUndefined();
  });

  it("all new cards are started before the exam when the plan is followed", () => {
    for (const [total, days] of [[7, 3], [100, 10], [31, 5], [500, 30], [12, 1]]) {
      let cards = many(total);
      for (let d = 0; d < days; d++) {
        const at = addDays(today, d) + 1;
        const take = new Set(cards.filter((c) => c.state === "new").slice(0, examPlan(cards, at, iso(days), 0, 0)!.perDay).map((c) => c.id));
        cards = cards.map((c) => (take.has(c.id) ? { ...c, state: "rev", due: at + 40 * 86_400_000, interval: 40, lastReview: at } : c));
      }
      expect(cards.filter((c) => c.state === "new")).toHaveLength(0);
    }
  });

  it("every card comes up once more before the exam, spread over the last days", () => {
    const cards = many(60, known);
    const shown = (d: number, list: Card[]) => mixedQueue([{ cards: list, newDone: 0, exam: iso(6) }], addDays(today, d) + 1, 0);
    expect(shown(0, cards)).toHaveLength(0);
    let list = cards;
    const perDay: number[] = [];
    for (let d = 0; d < 6; d++) {
      const q = new Set(shown(d, list).map((c) => c.id));
      perDay.push(q.size);
      list = list.map((c) => (q.has(c.id) ? { ...c, lastReview: addDays(today, d) + 1 } : c));
    }
    expect(perDay.reduce((a, b) => a + b, 0)).toBe(60);
    expect(perDay.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(Math.min(...perDay.slice(4))).toBeGreaterThan(15);
    // after that nothing is left for the day of the exam, and without a date the cards wait for their own time
    expect(shown(6, list)).toHaveLength(0);
    expect(mixedQueue([{ cards, newDone: 0 }], addDays(today, 5), 0)).toHaveLength(0);
  });

  it("the number of cards for today is the same everywhere", () => {
    const cards = [...many(20, known), ...many(8), ...many(3, { state: "learn", due: now - 1 })];
    const plan = examPlan(cards, now, iso(1), 2, 0)!;
    const load = dayLoad(cards, now, 2, 0, plan);
    expect(load).toMatchObject({ fresh: 8, learn: 3 });
    expect(mixedQueue([{ cards, newDone: 0, exam: iso(1) }], now, 2)).toHaveLength(load.due);
    expect(repeatPlan(cards, now, 7, plan.due)[0].n).toBe(load.learn + load.rev);
  });

  it("SM-2: an early repetition does not blow up the interval", () => {
    const c = { ...card(), state: "rev" as const, interval: 30, ease: 2.5, due: addDays(today, 25) + 9 * 3600_000 };
    expect(schedule(c, 2, now).interval).toBe(30);
    expect(schedule({ ...c, due: now }, 2, now).interval).toBe(75);
  });

  it("the date is checked when it comes from another device", () => {
    const deck = { id: "d", name: "Химия", createdAt: 1, updatedAt: 1 };
    expect(isValidRecord("deck", "d", { ...deck, exam: "2026-12-20" })).toBe(true);
    expect(isValidRecord("deck", "d", { ...deck, exam: "x".repeat(50) })).toBe(false);
  });
});

describe("weak spots", () => {
  const from = addDays(today, -30);
  const review = (c: Card, grade: 0 | 1 | 2 | 3, days: number, state: Review["state"] = "rev"): Review =>
    ({ id: `r${n++}`, cardId: c.id, deckId: "d", grade, at: addDays(today, days) + 1, interval: 1, ease: 2.5, state });

  it("forgotten cards stay until they are remembered again", () => {
    const [once, back, twice, old, first, test, healed] = many(7);
    test.missAt = addDays(today, -1);
    healed.missAt = addDays(today, -3);
    const list = weakCards([once, back, twice, old, first, test, healed, card()], [
      review(once, 0, -3), review(once, 2, -3, "learn"),
      review(back, 0, -3), review(back, 2, -2),
      review(twice, 0, -9), review(twice, 0, -6), review(twice, 2, -2),
      review(old, 0, -40),
      review(first, 0, -1, "new"),
      review(healed, 1, -1),
    ], from);
    expect(list.map((w) => [w.card.id, w.misses, w.test])).toEqual([[twice.id, 2, false], [once.id, 1, false], [test.id, 0, true]]);
  });

  it("finds the section of the material", () => {
    const pars = ["Вступление без заголовка.", "Мембрана", "Она отделяет клетку.", "Состоит из липидов.", "Ядро", "Хранит ДНК."];
    const cards = [card({ src: "m:0:0" }), card({ src: "m:0:2" }), card({ src: "m:0:3" }), card({ src: "m:0:5" }), card({ src: "gone:0:1" }), card()];
    const weak = [cards[1], cards[2], cards[0], cards[4]].map((c) => ({ card: c, misses: 1, test: false }));
    expect(weakPlaces(weak, cards, (d) => (d === "m" ? pars : undefined))).toEqual([
      { doc: "m", part: 0, par: 1, title: "Мембрана", weak: 2, total: 2 },
      { doc: "m", part: 0, par: 0, title: "", weak: 1, total: 1 },
    ]);
  });

  it("a test mistake syncs on its own, next to changes from another device", () => {
    const c = card();
    const missed = touchCard({ ...c, missAt: now }, ["missAt"], now + 1);
    const edited = touchCard({ ...c, translation: "новый" }, ["translation"], now + 2);
    expect(mergeCard(missed, edited)).toMatchObject({ missAt: now, translation: "новый" });
    expect(mergeCard(edited, missed)).toMatchObject({ missAt: now, translation: "новый" });
  });
});
