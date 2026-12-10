import { describe, expect, it } from "vitest";
import { editCard, makeCard } from "./cards.ts";
import { applyUsage, cardSentences, formatUsage, needsUsage, parseUsage } from "./usage.ts";
import { mergeCard } from "./sync.ts";

const r = { about: "Танцы вдвоём под музыку.", exampleT: "Мои родители танцуют.", examples: [{ s: "I like ballroom dancing.", t: "Я люблю бальные танцы." }] };
const dictCard = () => {
  const c = makeCard("d", { word: "ballroom dancing", translation: "бальные танцы", example: "My parents dance." }, 1);
  return { ...c, note: "Formal social dancing in couples", fieldSource: { ...c.fieldSource, note: "dict" as const } };
};

describe("sentences on a card", () => {
  it("survives being written as text and read back, even with a | inside", () => {
    expect(parseUsage(formatUsage([{ s: "a | b", t: "в" }, { s: "c" }]))).toEqual([{ s: "a, b", t: "в" }, { s: "c" }]);
    expect(parseUsage(undefined)).toEqual([]);
  });

  it("adds sentences and replaces a dictionary description, but never the user's note", () => {
    const c = applyUsage(dictCard(), r, "My parents dance.", 5);
    expect(c.note).toBe(r.about);
    expect(cardSentences(c)).toEqual([{ s: "My parents dance.", t: "Мои родители танцуют." }, { s: "I like ballroom dancing.", t: "Я люблю бальные танцы." }]);
    expect(needsUsage(c)).toBe(false);
    const own = applyUsage({ ...dictCard(), note: "моя заметка", fieldSource: { note: "user" } }, r, undefined, 5);
    expect(own.note).toBe("моя заметка");
    expect(own.usage).toBe("I like ballroom dancing. | Я люблю бальные танцы.");
  });

  it("hides a dictionary example once there are simple ones, keeps the user's", () => {
    const usage = "I run. | Я бегаю.";
    expect(cardSentences({ example: "Long one.", usage, fieldSource: { example: "dict" } })).toHaveLength(1);
    expect(cardSentences({ example: "Mine.", usage, fieldSource: { example: "user" } })[0]).toEqual({ s: "Mine." });
    expect(cardSentences({ example: "Long one.", fieldSource: { example: "dict" } })).toEqual([{ s: "Long one." }]);
  });

  it("asks again when the word or translation changes, not when the user removed the sentences", () => {
    const c = applyUsage(dictCard(), r, undefined, 5);
    const form = { word: c.word, translation: c.translation, example: c.example, note: c.note, usage: c.usage };
    expect(editCard(c, form, 6).usage).toBe(c.usage);
    expect(needsUsage(editCard(c, { ...form, translation: "танцы" }, 6))).toBe(true);
    expect(needsUsage(editCard(c, { ...form, word: "waltz" }, 6))).toBe(true);
    const gone = editCard(c, { ...form, usage: "" }, 6);
    expect(needsUsage(gone)).toBe(false);
    expect(cardSentences(gone)).toEqual([{ s: "My parents dance." }]);
    const mine = editCard(c, { ...form, usage: "My own. | Моё.", translation: "танцы" }, 6);
    expect(mine.usage).toBe("My own. | Моё.");
  });

  it("syncs: a device that doesn't know the field can't erase it", () => {
    const old = dictCard(), c = applyUsage(old, r, undefined, 5);
    for (const m of [mergeCard(old, c), mergeCard(c, old)]) expect([m.usage, m.fieldSource.usage]).toEqual([c.usage, "ai"]);
    // the old app answered the card later: progress is newer, sentences stay
    const studied = { ...old, reps: 1, updatedAt: 9, ft: { ...old.ft, srs: 9 } };
    expect(mergeCard(studied, c)).toMatchObject({ usage: c.usage, reps: 1 });
    const gone = editCard(c, { word: c.word, translation: c.translation, example: c.example, note: c.note, usage: "" }, 6);
    expect(needsUsage(mergeCard(c, gone))).toBe(false);
  });
});
