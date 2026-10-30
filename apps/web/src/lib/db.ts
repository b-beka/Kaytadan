import Dexie, { type Table } from "dexie";
import { DEFAULT_PREFS, schedule, uid, type Card, type Deck, type Grade, type Prefs, type Review } from "@kaytadan/core";

interface KV {
  key: string;
  value: unknown;
}

class KaytadanDB extends Dexie {
  decks!: Table<Deck, string>;
  cards!: Table<Card, string>;
  reviews!: Table<Review, string>;
  kv!: Table<KV, string>;
  constructor() {
    super("kaytadan");
    this.version(1).stores({
      decks: "id",
      cards: "id, deckId, due",
      reviews: "id, at, cardId, deckId",
      kv: "key",
    });
  }
}

export const db = new KaytadanDB();
export { uid, makeCard, editCard, type WordInput } from "@kaytadan/core";

export interface AnswerUndo {
  before: Card;
  reviewId: string;
}

export async function answer(card: Card, grade: Grade): Promise<AnswerUndo> {
  const now = Date.now();
  const next = schedule(card, grade, now);
  const reviewId = uid();
  await db.transaction("rw", db.cards, db.reviews, async () => {
    await db.cards.put({ ...card, ...next, updatedAt: now });
    await db.reviews.add({
      id: reviewId,
      cardId: card.id,
      deckId: card.deckId,
      grade,
      at: now,
      interval: next.interval,
      ease: next.ease,
      state: card.state,
    });
  });
  return { before: card, reviewId };
}

export async function undoAnswer(u: AnswerUndo) {
  await db.transaction("rw", db.cards, db.reviews, async () => {
    await db.cards.put(u.before);
    await db.reviews.delete(u.reviewId);
  });
}

export async function getPrefs(): Promise<Prefs> {
  const row = await db.kv.get("prefs");
  return { ...DEFAULT_PREFS, ...((row?.value as Partial<Prefs>) ?? {}) };
}
/** Read-modify-write in one transaction, so quick repeated taps don't overwrite each other. */
export async function setPrefs(patch: Partial<Prefs> | ((p: Prefs) => Partial<Prefs>)) {
  await db.transaction("rw", db.kv, async () => {
    const cur = await getPrefs();
    await db.kv.put({ key: "prefs", value: { ...cur, ...(typeof patch === "function" ? patch(cur) : patch) } });
  });
}

export interface Backup {
  app: "kaytadan";
  version: 1;
  exportedAt: number;
  decks: Deck[];
  cards: Card[];
  reviews: Review[];
  prefs: Prefs;
}

export async function exportAll(): Promise<Backup> {
  return {
    app: "kaytadan",
    version: 1,
    exportedAt: Date.now(),
    decks: await db.decks.toArray(),
    cards: await db.cards.toArray(),
    reviews: await db.reviews.toArray(),
    prefs: await getPrefs(),
  };
}

export async function importAll(b: Backup) {
  if (b?.app !== "kaytadan" || !Array.isArray(b.decks) || !Array.isArray(b.cards)) {
    throw new Error("Это не файл резервной копии Kaytadan");
  }
  await db.transaction("rw", [db.decks, db.cards, db.reviews, db.kv], async () => {
    await Promise.all([db.decks.clear(), db.cards.clear(), db.reviews.clear()]);
    await db.decks.bulkPut(b.decks);
    await db.cards.bulkPut(b.cards);
    await db.reviews.bulkPut(b.reviews ?? []);
    await db.kv.put({ key: "prefs", value: b.prefs ?? DEFAULT_PREFS });
  });
}

export async function wipeAll() {
  await db.transaction("rw", [db.decks, db.cards, db.reviews, db.kv], async () => {
    await Promise.all([db.decks.clear(), db.cards.clear(), db.reviews.clear(), db.kv.clear()]);
  });
}
