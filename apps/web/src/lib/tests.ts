/** Tests kept as decks: every question is a card (question → right answer) with its own wrong options. */
import { normalizeAnswer, type TestItem } from "@kaytadan/core";
import { db, makeCard, uid } from "./db";
import { clip, LIMITS, stamp } from "./clock";

export type SavedQuestion = TestItem & { explain?: string };

/** Adds the questions to a new subject deck (target "new") or an existing one; repeated questions are skipped. */
export async function saveTestDeck(items: SavedQuestion[], target: string, name: string): Promise<{ deckId: string; added: number; skipped: number }> {
  const now = stamp();
  let deckId = target;
  return db.transaction("rw", db.decks, db.cards, async () => {
    const seen = new Set<string>();
    if (target === "new") {
      deckId = uid();
      await db.decks.add({ id: deckId, name: clip(name.trim(), LIMITS.deckName) || "Тест", kind: "subject", createdAt: now, updatedAt: now });
    } else {
      await db.cards.where("deckId").equals(deckId).each((c) => {
        if (!c.deleted) seen.add(normalizeAnswer(c.word));
      });
    }
    const fresh = items.filter((it) => {
      const k = normalizeAnswer(it.q);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    await db.cards.bulkAdd(
      fresh.map((it, i) =>
        makeCard(
          deckId,
          {
            word: clip(it.q, LIMITS.word)!,
            translation: clip(it.a, LIMITS.text),
            example: clip(it.explain, LIMITS.text),
            wrong: clip(it.wrong.join("\n"), LIMITS.text),
          },
          now + i,
        ),
      ),
    );
    return { deckId, added: fresh.length, skipped: items.length - fresh.length };
  });
}
