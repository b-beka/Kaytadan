import { touchCard } from "./cards.ts";
import type { Card, CardGroup } from "./types.ts";

// Simple sentences with a word and their translations. A card keeps them as text, one per line:
// "sentence | translation" — easy to edit by hand and to sync.

export interface UsagePair {
  s: string;
  t?: string;
}
/** What the server's AI wrote about one word. */
export interface UsageResult {
  /** short explanation in the learner's language */
  about?: string;
  /** translation of the example the card already had */
  exampleT?: string;
  examples: UsagePair[];
}

const one = (s: string) => s.replace(/\s+/g, " ").replace(/\s*\|\s*/g, ", ").trim();

export const formatUsage = (pairs: UsagePair[]) =>
  pairs
    .map((p) => (p.t ? `${one(p.s)} | ${one(p.t)}` : one(p.s)))
    .filter(Boolean)
    .join("\n");

export const parseUsage = (text: string | undefined): UsagePair[] =>
  (text ?? "")
    .split("\n")
    .map((line) => {
      const i = line.indexOf("|");
      const s = (i < 0 ? line : line.slice(0, i)).trim(), t = i < 0 ? "" : line.slice(i + 1).trim();
      return t ? { s, t } : { s };
    })
    .filter((p) => p.s);

/** At most this many sentences are shown on a card: two are enough to see how a word is used. */
export const MAX_SENTENCES = 2;

/** Sentences to show on a card. The plain example stays, unless it came from a dictionary and there are simple ones with a translation. */
export function cardSentences(c: Pick<Card, "example" | "usage" | "fieldSource">): UsagePair[] {
  return allSentences(c).slice(0, MAX_SENTENCES);
}
function allSentences(c: Pick<Card, "example" | "usage" | "fieldSource">): UsagePair[] {
  const pairs = parseUsage(c.usage);
  const ex = c.example?.trim();
  if (!ex || pairs.some((p) => p.s === one(ex)) || (pairs.length && c.fieldSource.example === "dict")) return pairs;
  return [{ s: ex }, ...pairs];
}

/** Whole sentences and long phrases need no sentences of their own. An empty text means the user removed them. */
export const needsUsage = (c: Card) => !c.deleted && c.usage === undefined && c.word.length <= 60;

/** Adds the sentences and replaces a dictionary description with the short explanation; what the user wrote is never touched. */
export function applyUsage(card: Card, r: UsageResult, sentExample: string | undefined, now: number): Card {
  if (card.usage !== undefined) return card;
  const pairs = [...(sentExample && r.exampleT ? [{ s: sentExample, t: r.exampleT }] : []), ...r.examples];
  if (!pairs.length) return card;
  const next: Card = { ...card, usage: formatUsage(pairs), fieldSource: { ...card.fieldSource, usage: "ai" } };
  const changed: CardGroup[] = ["usage"];
  const src = card.fieldSource.note;
  if (r.about && (!card.note || src === "dict" || src === "ai")) {
    next.note = r.about;
    next.fieldSource.note = "ai";
    changed.push("note");
  }
  return touchCard(next, changed, now);
}
