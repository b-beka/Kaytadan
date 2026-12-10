import { describe, expect, it } from "vitest";
import { makeCard } from "./cards.ts";
import { schedule } from "./srs.ts";
import { isValidRecord, mergeCard, mergeRecord, mergeReview, stableJson } from "./sync.ts";
import type { Card, Review } from "./types.ts";

const T0 = Date.UTC(2026, 9, 30);
const base = (): Card => ({ ...makeCard("d1", { word: "cat", translation: "кот" }, T0), id: "c1" });

describe("mergeCard", () => {
  it("keeps an edit from one device and an answer from another", () => {
    const b = base();
    const laptop: Card = { ...b, translation: "кошка", updatedAt: T0 + 10, ft: { ...b.ft, content: T0 + 10 } };
    const phone: Card = { ...b, ...schedule(b, 2, T0 + 20), updatedAt: T0 + 20, ft: { ...b.ft, srs: T0 + 20 } };
    const m = mergeCard(laptop, phone);
    expect([m.translation, m.state, m.step]).toEqual(["кошка", "learn", 1]);
    expect(m.updatedAt).toBe(T0 + 20);
  });

  it("gives the same result in either order, even on equal times", () => {
    const b = base();
    const x: Card = { ...b, translation: "A" };
    const y: Card = { ...b, translation: "B" };
    expect(stableJson(mergeCard(x, y))).toBe(stableJson(mergeCard(y, x)));
    const p: Card = { ...b, translation: "P", updatedAt: T0 + 5, ft: { content: T0 + 5 } };
    expect(stableJson(mergeCard(p, b))).toBe(stableJson(mergeCard(b, p)));
  });

  it("deletion and moving to another deck are tracked separately", () => {
    const b = base();
    const deleted: Card = { ...b, deleted: true, updatedAt: T0 + 5, ft: { ...b.ft, del: T0 + 5 } };
    const moved: Card = { ...b, deckId: "d2", updatedAt: T0 + 9, ft: { ...b.ft, deck: T0 + 9 } };
    const m = mergeCard(deleted, moved);
    expect([m.deleted, m.deckId]).toEqual([true, "d2"]);
    const restored: Card = { ...m, deleted: undefined, updatedAt: T0 + 30, ft: { ...m.ft, del: T0 + 30 } };
    expect(mergeCard(m, restored).deleted).toBeUndefined();
  });

  it("works with old cards that have no per-group times", () => {
    const old = { ...base(), ft: undefined, updatedAt: T0 };
    const fresh: Card = { ...old, translation: "новое", updatedAt: T0 + 1 };
    expect(mergeCard(old, fresh).translation).toBe("новое");
  });
});

describe("mergeReview and records", () => {
  const r: Review = { id: "r1", cardId: "c1", deckId: "d1", grade: 2, at: T0, interval: 1, ease: 2.5, state: "new" };
  it("an undone answer stays undone", () => {
    expect(mergeReview(r, { ...r, deleted: true, updatedAt: T0 + 5 }).deleted).toBe(true);
    expect(mergeReview({ ...r, deleted: true, updatedAt: T0 + 5 }, r).deleted).toBe(true);
  });
  it("decks and settings: newest wins", () => {
    const d1 = { id: "d1", name: "A", createdAt: T0, updatedAt: T0 };
    const d2 = { ...d1, name: "B", updatedAt: T0 + 1 };
    expect((mergeRecord("deck", d1, d2) as typeof d1).name).toBe("B");
    expect((mergeRecord("deck", d2, d1) as typeof d1).name).toBe("B");
    expect(mergeRecord("setting", undefined, { id: "prefs", value: 1, updatedAt: T0 })).toEqual({ id: "prefs", value: 1, updatedAt: T0 });
  });
  it("validates shapes from other devices", () => {
    expect(isValidRecord("card", "c1", base())).toBe(true);
    expect(isValidRecord("card", "other", base())).toBe(false);
    expect(isValidRecord("card", "c1", { ...base(), state: "weird" })).toBe(false);
    expect(isValidRecord("review", "r1", r)).toBe(true);
    expect(isValidRecord("review", "r1", { ...r, grade: 7 })).toBe(false);
    expect(isValidRecord("deck", "d", { id: "d", name: 5 })).toBe(false);
    expect(isValidRecord("setting", "prefs", { id: "prefs", value: { dailyNew: 10 }, updatedAt: T0 })).toBe(true);
  });
});

describe("clock and limits", () => {
  it("never goes backwards and catches up with stamps from other devices", async () => {
    const { makeClock } = await import("./clock.ts");
    let wall = 1000, saved = 0;
    const c = makeClock(() => saved, (t) => (saved = t), () => wall);
    expect(c.now()).toBe(1000);
    wall = 500; // the device clock jumped back
    expect(c.now()).toBe(1001);
    c.observe(9000); // a record from a device whose clock runs ahead
    expect(c.now()).toBe(9001);
    const reloaded = makeClock(() => saved, () => {}, () => wall);
    expect(reloaded.now()).toBe(9002); // remembered across restarts
  });
  it("rejects oversized records", async () => {
    const { MAX_RECORD_BYTES } = await import("./sync.ts");
    expect(isValidRecord("card", "c1", { ...base(), note: "x".repeat(MAX_RECORD_BYTES) })).toBe(false);
  });

  it("materials: long texts are accepted, broken ones are not, the newest wins", () => {
    const part = { id: "m1:0", docId: "m1", i: 0, text: "я".repeat(12_000), updatedAt: T0 };
    const doc = { id: "m1", deckId: "d1", name: "Лекция", chars: 12_000, parts: 1, createdAt: T0, updatedAt: T0 };
    expect(isValidRecord("part", "m1:0", part)).toBe(true);
    expect(isValidRecord("part", "m1:0", { ...part, text: "я".repeat(20_001) })).toBe(false);
    expect(isValidRecord("part", "m1:0", { ...part, summary: "текст" })).toBe(false);
    expect(isValidRecord("doc", "m1", doc)).toBe(true);
    expect(isValidRecord("doc", "m1", { ...doc, parts: "1" })).toBe(false);
    expect(isValidRecord("later" as "doc", "m1", doc)).toBe(false);
    const renamed = { ...doc, name: "Клетка", updatedAt: T0 + 1 };
    expect(mergeRecord("doc", doc, renamed)).toEqual(renamed);
    expect(mergeRecord("doc", renamed, doc)).toEqual(renamed);
  });
});
