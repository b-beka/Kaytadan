/**
 * Practice modes: extra ways to go over a deck. They don't change the learning schedule —
 * that stays with the main study screen.
 */
import { normalizeAnswer, pickDistractors, shuffle } from "./answer.ts";

export interface PracticeItem {
  id: string; q: string; a: string; example?: string; audioUrl?: string;
  /** the card's own wrong options (from an imported test) */
  wrong?: string[];
  /** speech language when the cards come from different topics */
  lang?: string;
}

/** Wrong options for a card: its own when it has them, otherwise other cards' answers. */
export function optionsFor(it: PracticeItem, pool: readonly string[], n = 3, rnd: () => number = Math.random): string[] {
  return it.wrong?.length ? shuffle(it.wrong, rnd).slice(0, n) : pickDistractors(it.a, pool, n, rnd);
}

/** Put an item back a few places later (not at the very end), so a missed card comes up again soon. */
export function requeue<T>(queue: readonly T[], item: T, gap = 3): T[] {
  const next = [...queue];
  next.splice(Math.min(gap, next.length), 0, item);
  return next;
}

/** Letters of a word in a new order (spaces stay out); never the original order when another one exists. */
export function scramble(word: string, rnd: () => number = Math.random): string[] {
  const letters = [...word.trim()].filter((ch) => ch !== " ");
  if (new Set(letters.map((l) => l.toLowerCase())).size < 2) return letters;
  for (let i = 0; i < 20; i++) {
    const s = shuffle(letters, rnd);
    if (s.join("").toLowerCase() !== letters.join("").toLowerCase()) return s;
  }
  return [...letters.slice(1), letters[0]];
}

/** Words that make a fair "build the word" puzzle: 2–20 letters, at most three words. */
export const buildable = (word: string) => {
  const letters = [...word.trim()].filter((ch) => ch !== " ").length;
  return letters >= 2 && letters <= 20 && word.trim().split(/\s+/).length <= 3;
};

export interface TrueFalse { id: string; q: string; shown: string; right: string; correct: boolean }

/** "True or false": about half the pairs are real, the rest get another card's answer. */
export function trueFalseRound(items: readonly PracticeItem[], n: number, rnd: () => number = Math.random): TrueFalse[] {
  const pool = items.map((i) => i.a);
  const answers = new Set(pool.map(normalizeAnswer)).size;
  return shuffle(items, rnd).slice(0, n).map((it) => {
    const fake = (answers > 1 || it.wrong?.length) && rnd() < 0.5 ? optionsFor(it, pool, 1, rnd)[0] : undefined;
    return { id: it.id, q: it.q, shown: fake ?? it.a, right: it.a, correct: !fake };
  });
}

/** Rounds for the pairs game: groups of up to `size` cards whose answers all differ (so every match is clear). */
export function pairRounds(items: readonly PracticeItem[], size = 6, rnd: () => number = Math.random): PracticeItem[][] {
  const rounds: PracticeItem[][] = [];
  let left = shuffle(items, rnd);
  while (left.length) {
    const round: PracticeItem[] = [];
    const used = new Set<string>();
    const rest: PracticeItem[] = [];
    for (const it of left) {
      const keys = [normalizeAnswer(it.a), normalizeAnswer(it.q)];
      if (round.length < size && !keys.some((k) => used.has(k))) {
        round.push(it);
        keys.forEach((k) => used.add(k));
      } else rest.push(it);
    }
    // a single card left over cannot make a game: it joins a round without the same answer, or takes a card from one
    const clash = (x: PracticeItem) => [x.a, x.q].some((k) => used.has(normalizeAnswer(k)));
    const roomy = round.length === 1 ? rounds.find((r) => r.length <= size && !r.some(clash)) : undefined;
    const donor = round.length === 1 ? rounds.find((r) => r.length > 2 && r.some((x) => !clash(x))) : undefined;
    if (roomy) roomy.push(round[0]);
    else {
      if (donor) round.push(...donor.splice(donor.findIndex((x) => !clash(x)), 1));
      rounds.push(round);
    }
    left = rest;
  }
  return rounds;
}

/**
 * "Learn" mode: every card is first recognised among options, then typed from memory.
 * A mistake sends the card back to the options step and a little later in the queue.
 */
export interface LearnCard { item: PracticeItem; step: "choice" | "type" }
export function learnAnswer(queue: readonly LearnCard[], right: boolean): { queue: LearnCard[]; done: boolean } {
  const [cur, ...rest] = queue;
  if (!cur) return { queue: [], done: false };
  if (right && cur.step === "type") return { queue: rest, done: true };
  return { queue: requeue(rest, { item: cur.item, step: right ? "type" : "choice" }, right ? 4 : 2), done: false };
}
