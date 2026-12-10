import { describe, expect, it } from "vitest";
import { buildable, learnAnswer, optionsFor, pairRounds, requeue, scramble, trueFalseRound, type LearnCard, type PracticeItem } from "./practice.ts";

const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length];
};
const items: PracticeItem[] = ["яблоко", "груша", "слива", "вишня", "персик", "киви", "манго", "лайм"].map((a, i) => ({ id: String(i), q: `w${i}`, a }));

describe("practice modes", () => {
  it("requeue puts a missed card a few places later", () => {
    expect(requeue([1, 2, 3, 4, 5], 9, 3)).toEqual([1, 2, 3, 9, 4, 5]);
    expect(requeue([1], 9, 3)).toEqual([1, 9]);
  });

  it("scramble keeps the letters, drops spaces and changes the order", () => {
    for (let k = 0; k < 20; k++) {
      const s = scramble("look after");
      expect([...s].sort()).toEqual([..."lookafter"].sort());
      expect(s.join("")).not.toBe("lookafter");
    }
    expect(scramble("aa")).toEqual(["a", "a"]);
    expect(buildable("apple")).toBe(true);
    expect(buildable("a")).toBe(false);
    expect(buildable("to be in your twenties")).toBe(false);
  });

  it("true or false mixes real and swapped answers", () => {
    const round = trueFalseRound(items, 8, seq(0.1, 0.9, 0.3, 0.7, 0.2, 0.6, 0.4, 0.8));
    expect(round).toHaveLength(8);
    for (const r of round) {
      if (r.correct) expect(r.shown).toBe(r.right);
      else expect(r.shown).not.toBe(r.right);
    }
    // a deck where every answer is the same can only give true pairs
    const same = items.map((i) => ({ ...i, a: "да" }));
    expect(trueFalseRound(same, 5).every((r) => r.correct)).toBe(true);
  });

  it("pairs rounds have distinct answers and use every card once", () => {
    const dup = [...items, { id: "x", q: "w9", a: "Яблоко" }];
    for (let n = 0; n < 300; n++) {
      const rounds = pairRounds(dup, 6);
      expect(rounds.flat().map((r) => r.id).sort()).toEqual(dup.map((d) => d.id).sort());
      for (const r of rounds) {
        const answers = r.map((x) => x.a.toLowerCase());
        expect(new Set(answers).size).toBe(answers.length);
        expect(r.length).toBeGreaterThan(1);
      }
    }
  });

  it("learn mode: options first, then typing; a mistake sends the card back", () => {
    let q: LearnCard[] = items.slice(0, 3).map((item) => ({ item, step: "choice" }));
    let r = learnAnswer(q, true); // w0 recognised → typing later
    expect(r.done).toBe(false);
    expect(r.queue.map((c) => `${c.item.q}:${c.step}`)).toEqual(["w1:choice", "w2:choice", "w0:type"]);
    q = r.queue;
    r = learnAnswer(q, false); // w1 missed → back a little
    expect(r.queue.map((c) => `${c.item.q}:${c.step}`)).toEqual(["w2:choice", "w0:type", "w1:choice"]);
    r = learnAnswer([{ item: items[0], step: "type" }], true);
    expect(r).toEqual({ queue: [], done: true });
    r = learnAnswer([{ item: items[0], step: "type" }, { item: items[1], step: "choice" }], false);
    expect(r.queue.map((c) => `${c.item.q}:${c.step}`)).toEqual(["w1:choice", "w0:choice"]);
  });
});

describe("own wrong options", () => {
  it("are used when a card has them", () => {
    const it0 = { id: "t", q: "Символ золота", a: "Au", wrong: ["Ag", "Cu", "Fe", "Pb"] };
    const opts = optionsFor(it0, ["яблоко", "груша"], 3);
    expect(opts).toHaveLength(3);
    expect(opts.every((o) => it0.wrong.includes(o))).toBe(true);
    // a lone card with its own options can still be shown with a false pairing
    const r = trueFalseRound([it0], 1, () => 0.1);
    expect(r[0].correct).toBe(false);
    expect(it0.wrong).toContain(r[0].shown);
  });
});
