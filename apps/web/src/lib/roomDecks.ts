/** Copies of a room's shared decks on this device: make one, and pull the changes the room accepted. */
import type { Card } from "@kaytadan/core";
import { api } from "./api";
import { db, editCard, makeCard, touchCard, uid, type WordInput } from "./db";
import { stamp } from "./clock";

export interface SharedCard { id: string; word: string; translation?: string; ipa?: string; pos?: string; example?: string; note?: string; wrong?: string }
interface Changes { id: string; name: string; lang: string | null; kind: string | null; rev: number; cards: (SharedCard & { rev: number; deleted: boolean })[] }

const FIELDS = ["word", "translation", "ipa", "pos", "example", "note", "wrong"] as const;
const originOf = (cardId: string) => `room:${cardId}`;
const input = (c: SharedCard): WordInput => ({ word: c.word, translation: c.translation, ipa: c.ipa, pos: c.pos, example: c.example, note: c.note, wrong: c.wrong ?? "" });
const same = (local: Card, c: SharedCard) => FIELDS.every((f) => (local[f] ?? "") === (c[f] ?? ""));

/** The card text a person can share: words and notes, no pictures or recordings. */
export const shareable = (c: Card) => {
  const out: Record<string, string> = { word: c.word };
  for (const f of FIELDS) if (f !== "word" && c[f]?.trim()) out[f] = c[f]!.trim().slice(0, 2000);
  out.word = c.word.trim().slice(0, 500);
  return out;
};

/** A new personal deck with the room deck's cards; progress is the person's own from here on. */
export async function copyRoomDeck(roomId: string, deckId: string): Promise<string> {
  const d = await api<Changes>(`/api/rooms/${roomId}/decks/${deckId}/changes`);
  const id = uid();
  const now = stamp();
  await db.transaction("rw", db.decks, db.cards, async () => {
    await db.decks.add({
      id, name: d.name, lang: d.lang ?? undefined, kind: d.kind === "subject" ? "subject" : undefined,
      source: { room: roomId, deck: deckId, rev: d.rev }, createdAt: now, updatedAt: now,
    });
    await db.cards.bulkAdd(d.cards.filter((c) => !c.deleted).map((c, i) => ({ ...makeCard(id, input(c), now + i), origin: originOf(c.id) })));
  });
  return id;
}

/** Bring a copy up to date: new cards are added, edited ones change (keeping progress), removed ones go. */
export async function updateCopy(localDeckId: string): Promise<{ added: number; changed: number; removed: number }> {
  const deck = await db.decks.get(localDeckId);
  if (!deck?.source) throw new Error("Это не копия колоды из комнаты");
  const { room, deck: shared } = deck.source;
  const d = await api<Changes>(`/api/rooms/${room}/decks/${shared}/changes`);
  const now = stamp();
  const result = { added: 0, changed: 0, removed: 0 };
  await db.transaction("rw", db.decks, db.cards, async () => {
    const mine = await db.cards.where("deckId").equals(localDeckId).toArray();
    const byOrigin = new Map(mine.filter((c) => c.origin?.startsWith("room:")).map((c) => [c.origin!, c]));
    let i = 0;
    for (const c of d.cards) {
      const local = byOrigin.get(originOf(c.id));
      if (c.deleted) {
        if (local && !local.deleted) {
          await db.cards.put(touchCard({ ...local, deleted: true }, ["del"], now));
          result.removed++;
        }
      } else if (!local) {
        await db.cards.add({ ...makeCard(localDeckId, input(c), now + i++), origin: originOf(c.id) });
        result.added++;
      } else if (!local.deleted && !same(local, c)) {
        await db.cards.put(editCard(local, input(c), now));
        result.changed++;
      }
    }
    await db.decks.update(localDeckId, { source: { ...deck.source!, rev: d.rev }, updatedAt: now });
  });
  return result;
}
