import { describe, expect, it } from "vitest";
import { editCard, makeCard } from "./cards.ts";
import { acceptSuggestion, applyEnrichment, needsEnrichment, posToRu, type DictResult } from "./enrich.ts";
import { mergeCard } from "./sync.ts";
import { stableJson } from "./sync.ts";

const T = Date.UTC(2026, 9, 31);
const dict: DictResult = {
  word: "serendipity", lang: "en", ipa: "/ˌsɛ.ɹən.ˈdɪ.pɪ.ti/", pos: "сущ.", example: "Meeting her was pure serendipity.",
  audioUrl: "https://api.dictionaryapi.dev/media/x.mp3", meaning: "luck in finding things", sources: ["freedict"],
};

describe("applyEnrichment", () => {
  it("fills only empty fields and never the user's", () => {
    const c = makeCard("d", { word: "serendipity", pos: "моё" }, T);
    const { card, suggestions } = applyEnrichment(c, dict, T + 5);
    expect([card.ipa, card.pos, card.example, card.audioUrl, card.note]).toEqual([dict.ipa, "моё", dict.example, dict.audioUrl, dict.meaning]);
    expect(card.fieldSource).toEqual({ pos: "user", ipa: "dict", example: "dict", note: "dict" });
    expect(card.missing).toEqual(["translation"]);
    expect(card.enrichedAt).toBe(T + 5);
    expect(suggestions).toEqual([]);
  });

  it("turns AI fixes into suggestions instead of changing the card", () => {
    const c = makeCard("d", { word: "recieve", translation: "магазин" }, T);
    const { card, suggestions } = applyEnrichment(c, { ...dict, word: "recieve", typo: "receive", translationFix: "журнал", falseFriend: "Ложный друг" }, T + 5);
    expect([card.word, card.translation]).toEqual(["recieve", "магазин"]);
    expect(suggestions.map((s) => [s.field, s.to])).toEqual([["word", "receive"], ["translation", "журнал"]]);
    const fixed = acceptSuggestion(card, suggestions[1], T + 9);
    expect([fixed.translation, fixed.fieldSource.translation, fixed.locked.includes("translation")]).toEqual(["журнал", "user", true]);
  });

  it("decides when to look a card up", () => {
    const c = makeCard("d", { word: "cat" }, T);
    expect(needsEnrichment(c, T)).toBe(true);
    const done = applyEnrichment(c, { word: "cat", lang: "en", sources: [] }, T).card;
    expect(needsEnrichment(done, T + 86_400_000)).toBe(false);
    expect(needsEnrichment(done, T + 31 * 86_400_000)).toBe(true);
    expect(needsEnrichment({ ...done, missing: [] }, T + 99 * 86_400_000)).toBe(false);
  });
});

describe("per-field merge", () => {
  it("dictionary data on one device and a hand edit on another both survive", () => {
    const base = makeCard("d", { word: "serendipity" }, T);
    const enriched = applyEnrichment(base, dict, T + 20).card; // later
    const edited = editCard(base, { word: "serendipity", translation: "счастливая случайность" }, T + 10);
    for (const m of [mergeCard(enriched, edited), mergeCard(edited, enriched)]) {
      expect([m.translation, m.ipa, m.example]).toEqual(["счастливая случайность", dict.ipa, dict.example]);
      expect(m.locked).toEqual(["translation"]);
      expect(m.missing).toEqual([]); // pos came from the dictionary too
    }
    expect(stableJson(mergeCard(enriched, edited))).toBe(stableJson(mergeCard(edited, enriched)));
  });

  it("the same field edited on two devices: the later edit wins with its lock", () => {
    const base = makeCard("d", { word: "cat" }, T);
    const a = editCard(base, { word: "cat", translation: "кот" }, T + 1);
    const b = editCard(base, { word: "cat", translation: "кошка" }, T + 2);
    const m = mergeCard(a, b);
    expect([m.translation, m.fieldSource.translation, m.locked]).toEqual(["кошка", "user", ["translation"]]);
  });

  it("maps parts of speech", () => {
    expect([posToRu("Noun"), posToRu("interjection"), posToRu("Gerund"), posToRu(undefined)]).toEqual(["сущ.", "межд.", "gerund", undefined]);
  });
});

describe("review fixes", () => {
  it("what the user typed beats a later dictionary fill from another device", () => {
    const base = makeCard("d", { word: "cat" }, T);
    const phone = editCard(base, { word: "cat", ipa: "/kat/ мой" }, T + 1); // offline, earlier
    const laptop = applyEnrichment(base, { word: "cat", lang: "en", ipa: "/kæt/", meaning: "a small animal", sources: ["x"] }, T + 50).card;
    for (const m of [mergeCard(phone, laptop), mergeCard(laptop, phone)]) {
      expect([m.ipa, m.fieldSource.ipa, m.locked]).toEqual(["/kat/ мой", "user", ["ipa"]]);
      expect([m.note, m.fieldSource.note]).toEqual(["a small animal", "dict"]);
    }
    const noteByUser = editCard(base, { word: "cat", note: "моя заметка" }, T + 2);
    expect(mergeCard(noteByUser, laptop).note).toBe("моя заметка");
  });

  it("changing the word clears dictionary data and re-queues the card", () => {
    const filled = applyEnrichment(makeCard("d", { word: "recieve", translation: "получать" }, T), { word: "recieve", lang: "en", ipa: "/x/", audioUrl: "https://a/x.mp3", sources: ["x"] }, T + 1).card;
    const fixed = editCard(filled, { word: "receive", translation: "получать" }, T + 2);
    expect([fixed.ipa, fixed.audioUrl, fixed.enrichedAt, fixed.translation, fixed.fieldSource]).toEqual([undefined, undefined, undefined, "получать", { translation: "user" }]);
    expect(needsEnrichment(fixed, T + 3)).toBe(true);
  });

  it("keeps a card in the queue when a source was down", () => {
    const c = makeCard("d", { word: "cat" }, T);
    const partial = applyEnrichment(c, { word: "cat", lang: "en", pos: "сущ.", sources: ["Wiktionary"], failed: ["Free Dictionary"] }, T + 1).card;
    expect([partial.pos, partial.enrichedAt, needsEnrichment(partial, T + 2)]).toEqual(["сущ.", undefined, true]);
  });

  it("knows when a suggestion no longer fits the card", async () => {
    const { suggestionFits } = await import("./enrich.ts");
    const c = makeCard("d", { word: "magazine", translation: "магазин" }, T);
    expect(suggestionFits(c, { field: "translation", from: "магазин" })).toBe(true);
    expect(suggestionFits(editCard(c, { word: "magazine", translation: "склад" }, T + 1), { field: "translation", from: "магазин" })).toBe(false);
  });
});
