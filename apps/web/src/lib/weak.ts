import { useLiveQuery } from "dexie-react-hooks";
import { addDays, startOfDay, touchCard, weakCards, wrongList, type Algorithm, type Card, type Deck, type PracticeItem, type WeakCard } from "@kaytadan/core";
import { answer, db } from "./db";
import { stamp } from "./clock";
import { plural } from "./ui";

/** Weak spots are counted over the last 30 days. */
export const weakFrom = () => addDays(startOfDay(Date.now()), -30);

/** Cards that keep being forgotten: in one topic, or in all topics outside the archive. */
export function useWeak(deckId?: string): WeakCard[] | undefined {
  return useLiveQuery(async () => {
    const from = weakFrom();
    const reviews = await db.reviews.where("at").aboveOrEqual(from).toArray();
    if (deckId) return weakCards(await db.cards.where("deckId").equals(deckId).toArray(), reviews, from);
    const active = (await db.decks.filter((d) => !d.deleted && !d.archived).toArray()).map((d) => d.id);
    return weakCards(await db.cards.where("deckId").anyOf(active).toArray(), reviews, from);
  }, [deckId]);
}

export const weakText = (w: WeakCard): string =>
  w.misses ? `забыли ${w.misses} ${plural(w.misses, "раз", "раза", "раз")}` : "ошибка в тесте";

/** Cards as tasks for a practice session; ones without an answer cannot be practised. */
export function practiceItems(cards: Card[], decks: Deck[]): PracticeItem[] {
  const lang = new Map(decks.map((d) => [d.id, d.lang]));
  return cards
    .filter((c) => c.word.trim() && c.translation?.trim())
    .map((c) => ({ id: c.id, q: c.word.trim(), a: c.translation!.trim(), example: c.example, audioUrl: c.audioUrl, wrong: wrongList(c.wrong), lang: lang.get(c.deckId) }));
}

/**
 * Remembers a wrong answer given in a test; a right one clears it. The schedule does not change,
 * except for real test questions (`learn`): testing is how they are learned, so a new or due one counts as studied.
 */
export async function testAnswer(cardId: string | undefined, ok: boolean, learn?: Algorithm) {
  if (!cardId) return; // a test that is not saved as cards yet
  if (learn) {
    const c = await db.cards.get(cardId);
    // known at the very first showing: no need to repeat it in ten minutes
    if (c && !c.deleted && (c.state === "new" || c.due <= Date.now())) await answer(c, !ok ? 0 : c.state === "new" ? 3 : 2, learn);
  }
  await db.transaction("rw", db.cards, async () => {
    const c = await db.cards.get(cardId);
    if (!c || (ok && !c.missAt)) return;
    await db.cards.put(touchCard({ ...c, missAt: ok ? 0 : Date.now() }, ["missAt"], stamp()));
  });
}
