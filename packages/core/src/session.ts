// How many cards one study session has and in which order they come.
import type { Card } from "./types.ts";

/** 0 = today's plan, -1 = everything that is left in the topic, otherwise that many cards. */
export const SESSION_SIZES = [0, 10, 20, 50, -1] as const;

/** A number that looks random but is always the same for the same card and seed, so the order doesn't jump after every answer. */
function mixed(id: string, seed: number): number {
  let h = 2166136261 ^ Math.floor(seed * 4294967296);
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}
const bySeed = (seed: number) => (a: Card, b: Card) => mixed(a.id, seed) - mixed(b.id, seed) || (a.id < b.id ? -1 : 1);

/** Cards being learned keep their place in front (they are timed), the rest is mixed. */
export function shuffleQueue(queue: Card[], seed: number): Card[] {
  return [...queue.filter((c) => c.state === "learn"), ...queue.filter((c) => c.state !== "learn").sort(bySeed(seed))];
}

/** The cards of one session. With a seed the new ones are taken from all over the topic, not from its beginning. */
export function pickSession(queue: Card[], size: number, seed?: number): Card[] {
  if (seed === undefined) return queue.slice(0, size);
  const fresh = queue.filter((c) => c.state === "new").sort(bySeed(seed));
  let k = 0;
  return queue.map((c) => (c.state === "new" ? fresh[k++] : c)).slice(0, size);
}
