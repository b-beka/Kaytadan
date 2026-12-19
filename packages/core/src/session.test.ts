import { describe, expect, it } from "vitest";
import { groupSynonyms, makeCard, mixedQueue, pickSession, shuffleQueue, startOfDay, type Card } from "./index.ts";

const now = startOfDay(Date.UTC(2026, 11, 12, 12)) + 12 * 3_600_000;
const cards: Card[] = Array.from({ length: 60 }, (_, i) => ({ ...makeCard("d", { word: `w${i}`, translation: "t" }, now - 1000 + i), id: `c${i}` }));
const ids = (list: Card[]) => list.map((c) => c.id);

describe("a study session of a chosen size", () => {
  it("is not held back by the daily limit", () => {
    const topic = [{ cards, newDone: 50 }];
    expect(mixedQueue(topic, now, 50)).toHaveLength(0);
    const all = mixedQueue(topic, now, Infinity);
    expect(all).toHaveLength(60);
    expect(ids(pickSession(all, 10))).toEqual(ids(cards.slice(0, 10)));
    expect(mixedQueue([{ cards, newDone: 50, exam: "2026-12-22" }], now, Infinity)).toHaveLength(60);
  });

  it("keeps to its own cards and shows the ones in learning early when nothing else is left", () => {
    const only = new Set(["c0", "c1"]);
    const learning = cards.map((c): Card => (c.id === "c0" ? { ...c, state: "learn", due: now + 5 * 60_000 } : c));
    expect(ids(mixedQueue([{ cards: learning, newDone: 0 }], now, Infinity, only))).toEqual(["c1"]);
    const last = learning.filter((c) => c.id !== "c1");
    expect(ids(mixedQueue([{ cards: last, newDone: 0 }], now, Infinity, only))).toEqual(["c0"]);
  });

  it("mixes the order without jumping, and takes cards from the whole topic", () => {
    const a = ids(shuffleQueue(cards, 0.3));
    expect(a).not.toEqual(ids(cards));
    expect([...a].sort()).toEqual(ids(cards).sort());
    // one card answered: the others stay in the same order
    expect(ids(shuffleQueue(cards.filter((c) => c.id !== a[0]), 0.3))).toEqual(a.slice(1));
    expect(ids(shuffleQueue(cards, 0.7))).not.toEqual(a);
    const picked = pickSession(cards, 10, 0.3);
    expect(new Set(ids(picked)).size).toBe(10);
    expect(picked.some((c) => Number(c.id.slice(1)) >= 10)).toBe(true);
    const learn: Card = { ...cards[5], state: "learn", due: now - 1 };
    expect(shuffleQueue([...cards.slice(0, 5), learn], 0.3)[0].id).toBe("c5");
  });
});

describe("synonyms together", () => {
  const card = (id: string, word: string, translation: string): Card => ({ ...makeCard("d", { word, translation }, now), id });
  it("pulls a synonym up right behind the first one and keeps the rest in order", () => {
    const q = [
      card("a", "have children", "завести детей"),
      card("b", "house", "здание"),
      card("c", "flat", "квартира"),
      card("d", "start a family", "создать семью, завести детей"),
      card("e", "building", "строение, здание"),
    ];
    expect(ids(groupSynonyms(q))).toEqual(["a", "d", "b", "e", "c"]);
  });
  it("leaves a queue without synonyms as it is", () => {
    expect(ids(groupSynonyms(cards.slice(0, 5).map((c, i) => ({ ...c, translation: `перевод ${i}` }))))).toEqual(["c0", "c1", "c2", "c3", "c4"]);
  });
});
