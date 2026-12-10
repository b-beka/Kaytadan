import { describe, expect, it } from "vitest";
import { buildQueue, dayLoad, detectMaterial, detectTable, makeCard, mixedQueue, sessionMinutes, type Card } from "./index.ts";

const DAY = 86_400_000;
const now = new Date(2026, 11, 10, 12).getTime();
let n = 0;
const card = (deckId: string, patch: Partial<Card> = {}): Card => ({ ...makeCard(deckId, { word: `w${n}`, translation: "t" }, now - DAY + n), id: `c${n++}`, ...patch });

describe("today's plan", () => {
  it("counts new cards up to the limit, cards being learned and repetitions", () => {
    const cards = [
      card("a"), card("a"), card("a"),
      card("a", { state: "learn", due: now - 1000 }),
      card("a", { state: "learn", due: now + 60_000 }),
      card("a", { state: "rev", due: now + 3600_000 }),
      card("a", { state: "rev", due: now + 2 * DAY }),
      card("a", { deleted: true }),
    ];
    expect(dayLoad(cards, now, 10, 8)).toEqual({ total: 7, fresh: 2, learn: 1, rev: 1, due: 4, known: 2 });
    expect(dayLoad(cards, now, 10, 12).fresh).toBe(0);
  });

  it("one topic: the same queue as before", () => {
    const cards = [card("a"), card("a", { state: "rev", due: now - DAY }), card("a", { state: "learn", due: now - 5 }), card("a", { state: "rev", due: now - 2 * DAY }), card("a")];
    expect(mixedQueue([{ cards, newDone: 0 }], now, 10)).toEqual(buildQueue(cards, now, 10, 0));
  });

  it("several topics: learning first, each topic has its own limit of new cards", () => {
    const a = [card("a"), card("a"), card("a", { state: "rev", due: now - DAY })];
    const b = [card("b"), card("b"), card("b", { state: "learn", due: now - 5 })];
    const q = mixedQueue([{ cards: a, newDone: 0 }, { cards: b, newDone: 1 }], now, 1);
    expect(q.map((c) => [c.deckId, c.state])).toEqual([["b", "learn"], ["a", "rev"], ["a", "new"]]);
  });

  it("cards due in a few minutes wait while another topic still has work", () => {
    const soon = card("a", { state: "learn", due: now + 5 * 60_000 });
    const fresh = card("b");
    expect(mixedQueue([{ cards: [soon], newDone: 0 }, { cards: [fresh], newDone: 0 }], now, 10)).toEqual([fresh]);
    expect(mixedQueue([{ cards: [soon], newDone: 0 }, { cards: [], newDone: 0 }], now, 10)).toEqual([soon]);
  });

  it("session length is never zero", () => {
    expect(sessionMinutes({ fresh: 0, learn: 0, rev: 1 })).toBe(1);
    expect(sessionMinutes({ fresh: 10, learn: 0, rev: 20 })).toBe(7);
  });
});

describe("what the user brought", () => {
  it("a ready-made test", () => {
    expect(detectMaterial("1. Столица Казахстана?\nA) Алматы\n*B) Астана\nC) Шымкент")).toBe("test");
    expect(detectMaterial("<question>2+2?\n<variant>4\n<variant>3\n<variant>5")).toBe("test");
  });
  it("a list of words", () => {
    expect(detectMaterial("apple — яблоко\nto borrow; занимать\nserendipity\tсчастливая случайность")).toBe("words");
    expect(detectMaterial("apple, яблоко\npear, груша")).toBe("words");
    expect(detectMaterial("serendipity\nto look after")).toBe("words");
  });
  it("a lecture, even with dashes, commas and a question at the end", () => {
    const p = "Клетка — это основная единица строения всех живых организмов, она способна к обмену веществ, росту и размножению.";
    expect(detectMaterial(p)).toBe("lecture");
    expect(detectMaterial([...Array(20).fill(p + " Её изучает цитология, и это важный раздел биологии с долгой историей наблюдений."), "1. Что изучает цитология?", "*A) клетки", "B) ткани"].join("\n"))).toBe("lecture");
    expect(detectMaterial("")).toBe("lecture");
  });
  it("tables", () => {
    expect(detectTable([["Вопрос", "Ответ", "Неверный"], ["2+2", "4", "5"]])).toBe("test");
    expect(detectTable([["Сколько хромосом у человека?", "46", "44", "48"]])).toBe("test");
    expect(detectTable([["apple", "яблоко", "I eat an apple"], ["pear", "груша"]])).toBe("words");
  });
});
