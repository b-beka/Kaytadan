import { describe, expect, it } from "vitest";
import { buildQueue, formatInterval, newSrs, preview, schedule } from "./srs.ts";
import { defaultRoles, dropHeader, parseLines, rowsToWords } from "./parse.ts";
import { PALETTES, averageHex, contrast, gradient, hex2rgba, hsv2rgb, isValidFill, lookVars, rgb2hex, rgb2hsv, sanitizeLook, solid } from "./theme.ts";
import { editCard, makeCard } from "./cards.ts";
import type { Card } from "./types.ts";

const NOW = new Date(2026, 9, 30, 12, 0).getTime();
const MIN = 60_000, DAY = 86_400_000;

describe("schedule", () => {
  it("walks a new card through learning steps and graduates it", () => {
    let s = newSrs(NOW);
    s = schedule(s, 2, NOW);
    expect([s.state, s.step, s.due - NOW]).toEqual(["learn", 1, 10 * MIN]);
    s = schedule(s, 2, NOW);
    expect([s.state, s.interval, s.due - NOW]).toEqual(["rev", 1, DAY]);
  });
  it("sends Easy straight to a 4-day review", () => {
    const s = schedule(newSrs(NOW), 3, NOW);
    expect([s.state, s.interval]).toEqual(["rev", 4]);
  });
  it("Again on a new card repeats in a minute", () => {
    const s = schedule(newSrs(NOW), 0, NOW);
    expect([s.state, s.due - NOW]).toEqual(["learn", MIN]);
  });
  it("grows review intervals by ease and handles lapses", () => {
    const rev = { ...newSrs(NOW), state: "rev" as const, interval: 10, ease: 2.5, reps: 5 };
    expect(schedule(rev, 2, NOW).interval).toBe(25);
    expect(schedule(rev, 1, NOW).interval).toBe(12);
    expect(schedule(rev, 3, NOW).interval).toBe(33);
    const lapsed = schedule(rev, 0, NOW);
    expect([lapsed.state, lapsed.lapses, lapsed.interval, lapsed.ease]).toEqual(["learn", 1, 5, 2.3]);
    // relearning graduates back with the kept interval
    expect(schedule(lapsed, 2, NOW).interval).toBe(5);
  });
  it("previews and formats intervals", () => {
    expect(preview(newSrs(NOW), NOW).map(formatInterval)).toEqual(["1 мин", "6 мин", "10 мин", "4 д"]);
    expect(formatInterval(60 * 24 * 45)).toBe("2 мес");
  });
});

describe("buildQueue", () => {
  const card = (id: string, extra: Partial<Card>): Card => ({
    ...newSrs(NOW), id, deckId: "d", word: id, fieldSource: {}, locked: [], missing: [],
    createdAt: NOW, updatedAt: NOW, ...extra,
  });
  it("puts due learning first, limits new cards, skips future reviews", () => {
    const cards = [
      card("n1", { createdAt: 1 }), card("n2", { createdAt: 2 }), card("n3", { createdAt: 3 }),
      card("r1", { state: "rev", due: NOW - DAY }), card("r2", { state: "rev", due: NOW + 3 * DAY }),
      card("l1", { state: "learn", due: NOW - MIN }), card("x", { deleted: true }),
    ];
    const q = buildQueue(cards, NOW, 2, 0).map((c) => c.id);
    expect(q[0]).toBe("l1");
    expect(q).toContain("r1");
    expect(q).not.toContain("r2");
    expect(q.filter((id) => id.startsWith("n"))).toEqual(["n1", "n2"]);
    expect(q).not.toContain("x");
  });
  it("shows learning cards early when nothing else is left", () => {
    expect(buildQueue([card("l", { state: "learn", due: NOW + 5 * MIN })], NOW, 0, 0)).toHaveLength(1);
  });
});

describe("parseLines", () => {
  it("handles mixed separators", () => {
    const rows = parseLines("apple — яблоко\nto borrow; занимать\nserendipity\tсчастливая случайность\nwell-known - известный\nmagazine, магазин\n\n");
    expect(rows).toEqual([
      ["apple", "яблоко"], ["to borrow", "занимать"], ["serendipity", "счастливая случайность"],
      ["well-known", "известный"], ["magazine", "магазин"],
    ]);
  });
  it("maps columns and drops a header", () => {
    const rows = dropHeader(parseLines("word;translation;example\ncat;кошка;The cat sleeps"));
    expect(rowsToWords(rows, defaultRoles(3))).toEqual([{ word: "cat", translation: "кошка", example: "The cat sleeps" }]);
    expect(rowsToWords([["кошка", "cat"]], ["translation", "word"])).toEqual([{ word: "cat", translation: "кошка", example: undefined }]);
  });
  it("recognizes headers in any order and keeps real first rows", () => {
    expect(dropHeader([["Перевод", "Слово"], ["кошка", "cat"]])).toEqual([["кошка", "cat"]]);
    expect(dropHeader([["Term", "Definition"], ["cat", "кошка"]])).toHaveLength(1);
    expect(dropHeader([["слово", "word"], ["cat", "кошка"]])).toHaveLength(1);
    expect(dropHeader([["word", "кошка"]])).toEqual([["word", "кошка"]]);
  });
});

describe("theme", () => {
  it("round-trips colors", () => {
    expect(rgb2hex(hex2rgba("#3fa60f"))).toBe("#3fa60f");
    const hsv = rgb2hsv({ r: 63, g: 166, b: 15 });
    expect(rgb2hex(hsv2rgb(hsv.h, hsv.s, hsv.v))).toBe("#3fa60f");
    expect(hex2rgba("#ff000080").a).toBe(0.5);
  });
  it("derives a dark theme from a dark background and keeps gradients", () => {
    const { vars, mode } = lookVars({ style: "glass", mode: "light", accent: gradient("linear", 90, [["#22d3ee", 0], ["#6366f1", 100]]), base: solid("#0a111d") });
    expect(mode).toBe("dark");
    expect(vars["--accent-fill"]).toContain("linear-gradient(90deg");
    expect(averageHex(gradient("linear", 0, [["#000000", 0], ["#ffffff", 100]]))).toBe("#808080");
  });
  it("sanitizes stored looks", () => {
    expect(sanitizeLook({ style: "pixel" }).style).toBe("cards");
    expect(sanitizeLook({ style: "glass", mode: "dark", accent: { stops: [{ c: { r: NaN } }] } }).accent).toBeNull();
  });
});

describe("cards", () => {
  it("creates a card from just a word and lists what is missing", () => {
    const c = makeCard("d", { word: "  apple ", translation: " " }, NOW);
    expect([c.word, c.translation, c.state, c.due]).toEqual(["apple", undefined, "new", NOW]);
    expect(c.missing).toEqual(["translation", "ipa", "pos", "example"]);
    expect(c.locked).toEqual([]);
  });
  it("locks fields the user typed, but not dictionary fields", () => {
    expect(makeCard("d", { word: "cat", translation: "кошка" }, NOW).locked).toEqual(["translation"]);
    const dict = makeCard("d", { word: "cat", ipa: "/kæt/" }, NOW, "dict");
    expect([dict.locked, dict.fieldSource.ipa]).toEqual([[], "dict"]);
  });
  it("editing locks changed fields, unlocks cleared ones and keeps progress", () => {
    const base = { ...makeCard("d", { word: "cat", ipa: "/kæt/" }, NOW, "dict"), state: "rev" as const, interval: 9 };
    const e = editCard(base, { word: "cat", ipa: "/kæt/", translation: "кошка", example: "" }, NOW + 1);
    expect(e.locked).toEqual(["translation"]);
    expect(e.fieldSource).toEqual({ ipa: "dict", translation: "user" });
    expect(e.missing).toEqual(["pos", "example"]);
    expect([e.state, e.interval, e.id]).toEqual(["rev", 9, base.id]);
    const cleared = editCard(e, { word: "cat", ipa: "/kæt/" }, NOW + 2);
    expect([cleared.locked, cleared.translation]).toEqual([[], undefined]);
  });
});

describe("palettes", () => {
  it("every preset stays readable: text, grades and buttons", () => {
    for (const p of PALETTES) {
      const at = `${p.group}: ${p.name}`;
      expect(isValidFill(p.accent) && isValidFill(p.base), at).toBe(true);
      const { vars: v } = lookVars({ style: "cards", mode: "system", accent: p.accent, base: p.base });
      if (!p.base || !p.accent) continue;
      for (const bg of [v["--bg"], v["--card"], v["--surface"]]) {
        expect(contrast(v["--ink"], bg), at + " ink").toBeGreaterThanOrEqual(7);
        expect(contrast(v["--muted"], bg), at + " muted").toBeGreaterThanOrEqual(4.4);
      }
      for (const g of ["--again", "--hard", "--good", "--easy"]) expect(contrast(v[g], v["--card"]), at + g).toBeGreaterThanOrEqual(4.5);
      for (const bg of [v["--bg"], v["--card"], v["--surface"]]) expect(contrast(v["--accent-ink"], bg), at + " icons").toBeGreaterThanOrEqual(4.5);
      const accent = averageHex(p.accent);
      expect(contrast(v["--on-accent"], accent), at + " button text").toBeGreaterThanOrEqual(4.5);
      expect(contrast(accent, v["--card"]), at + " button on card").toBeGreaterThanOrEqual(3);
    }
  });
  it("names are unique inside a group", () => {
    const keys = PALETTES.map((p) => p.group + p.name);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("a custom mid-tone background still gets readable text", () => {
    for (const bg of ["#7f7f7f", "#3fa60f", "#e0483a", "#2b6bff", "#22d0be"]) {
      const { vars: v } = lookVars({ style: "cards", mode: "system", accent: solid("#22b880"), base: solid(bg) });
      expect(contrast(v["--muted"], v["--card"]), bg).toBeGreaterThanOrEqual(4);
      // the tab bar: idle icons are muted, the open tab is accent-ink
      for (const c of ["--muted", "--accent-ink"]) expect(contrast(v[c], v["--surface"]), bg + c).toBeGreaterThanOrEqual(4);
    }
  });
});
