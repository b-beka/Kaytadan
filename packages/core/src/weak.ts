// What the learner keeps forgetting: single cards, and the sections of a material they were made from.
import { isHeading, parseSource } from "./docs.ts";
import type { Card, Review } from "./types.ts";

export interface WeakCard {
  card: Card;
  /** times it was forgotten in repetitions */
  misses: number;
  /** answered wrong in a test after that */
  test: boolean;
}

/**
 * Cards that were forgotten (or answered wrong in a test) since `from`, the hardest first.
 * A card leaves the list by itself: after one repetition it was remembered at, or two if it was forgotten more than once.
 * Its very first showing does not count, and neither do the "minutes later" steps.
 */
export function weakCards(cards: readonly Card[], reviews: readonly Review[], from: number): WeakCard[] {
  const of = new Map<string, Review[]>();
  for (const r of reviews) {
    if (r.deleted || r.at < from || r.state === "new") continue;
    const list = of.get(r.cardId);
    if (list) list.push(r);
    else of.set(r.cardId, [r]);
  }
  const out: WeakCard[] = [];
  for (const card of cards) {
    if (card.deleted) continue;
    const list = of.get(card.id) ?? [];
    const missed = list.filter((r) => r.grade === 0);
    const inTest = card.missAt && card.missAt >= from ? card.missAt : 0;
    const misses = missed.length;
    if (!misses && !inTest) continue;
    const last = Math.max(inTest, ...missed.map((r) => r.at));
    const good = list.filter((r) => r.state === "rev" && r.grade > 0 && r.at > last).length;
    if (good >= Math.min(2, misses + (inTest ? 1 : 0))) continue;
    out.push({ card, misses, test: inTest > 0 });
  }
  const score = (w: WeakCard) => w.misses + (w.test ? 1 : 0);
  return out.sort((a, b) => score(b) - score(a) || b.card.updatedAt - a.card.updatedAt);
}

export interface WeakPlace {
  doc: string;
  part: number;
  /** paragraph the section starts with */
  par: number;
  /** its heading; empty for text before the first heading */
  title: string;
  weak: number;
  total: number;
}

/**
 * Sections of the materials where cards are forgotten, the worst first. A section is the text under one heading.
 * `text(doc, part)` gives a part's paragraphs, or undefined when the material is gone.
 */
export function weakPlaces(weak: readonly WeakCard[], cards: readonly Card[], text: (doc: string, part: number) => string[] | undefined): WeakPlace[] {
  const bad = new Set(weak.map((w) => w.card.id));
  const places = new Map<string, WeakPlace>();
  for (const c of cards) {
    const ref = c.deleted ? undefined : parseSource(c.src);
    const pars = ref && text(ref.doc, ref.part);
    if (!ref || !pars?.[ref.par]) continue;
    let par = ref.par;
    while (par > 0 && !isHeading(pars[par])) par--;
    const title = isHeading(pars[par]) ? pars[par] : "";
    const key = `${ref.doc}:${ref.part}:${par}`;
    const p = places.get(key) ?? { doc: ref.doc, part: ref.part, par, title, weak: 0, total: 0 };
    p.total++;
    if (bad.has(c.id)) p.weak++;
    places.set(key, p);
  }
  return [...places.values()].filter((p) => p.weak > 0).sort((a, b) => b.weak - a.weak || b.weak / b.total - a.weak / a.total);
}
