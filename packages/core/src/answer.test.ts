import { describe, expect, it } from "vitest";
import { answerVariants, checkAnswer, editDistance, pickDistractors } from "./answer.ts";

describe("checkAnswer", () => {
  it("ignores case, ё, punctuation and extra spaces", () => {
    expect(checkAnswer("  Ёлка!! ", "елка")).toBe("right");
    expect(checkAnswer("16 декабря 1991", "16 декабря 1991")).toBe("right");
  });

  it("makes apostrophes and a trailing «...» optional", () => {
    expect(checkAnswer("im quite keen on", "I'm quite keen on ...")).toBe("right");
    expect(checkAnswer("I’m quite keen on", "I'm quite keen on ...")).toBe("right");
    expect(checkAnswer("dont", "don't")).toBe("right");
    expect(checkAnswer("don't", "dont")).toBe("right");
  });
  it("doesn't count a Cyrillic look-alike letter or an invisible character as a typo", () => {
    expect(checkAnswer("I quite fanсy", "I quite fancy …")).toBe("right"); // Cyrillic «с»
    expect(checkAnswer("І quite fancy", "I quite fancy …")).toBe("right"); // Kazakh «І»
    expect(checkAnswer("I quite fan\u200bcy", "I quite fancy …")).toBe("right");
    expect(checkAnswer("сок", "сок")).toBe("right");
    expect(checkAnswer("I quite fency", "I quite fancy …")).toBe("close");
  });
  it("accepts any listed variant", () => {
    expect(checkAnswer("здание", "дом, здание")).toBe("right");
    expect(checkAnswer("cope with", "to cope with")).toBe("right");
    expect(answerVariants("мимолётный, недолговечный (о славе)")).toContain("недолговечный");
  });

  it("forgives small typos in words but never in dates", () => {
    expect(checkAnswer("тщательнй", "тщательный")).toBe("close");
    expect(checkAnswer("1456", "1465")).toBe("wrong");
    expect(checkAnswer("кот", "кит")).toBe("wrong");
    expect(checkAnswer("", "дом")).toBe("wrong");
  });

  it("counts edits", () => {
    expect(editDistance("kitten", "sitting")).toBe(3);
    expect(editDistance("abc", "abcdef", 1)).toBe(2);
  });
});

describe("pickDistractors", () => {
  it("returns distinct wrong answers of the same kind first", () => {
    const pool = ["1465", "1465", "1723", "1731", "Абулхаир", "1916", "16 декабря 1991"];
    const out = pickDistractors("1465", pool, 3, () => 0.5);
    expect(out).toHaveLength(3);
    expect(out).not.toContain("1465");
    expect(out.every((o) => /\d/.test(o))).toBe(true);
    expect(new Set(out).size).toBe(3);
  });

  it("gives fewer options when the deck is small", () => {
    expect(pickDistractors("a", ["a", "b"], 3)).toEqual(["b"]);
  });
});
