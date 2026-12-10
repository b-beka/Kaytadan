import Dexie, { type Table } from "dexie";
import { DEFAULT_PREFS, OPTIONAL_FIELDS, schedule, touchCard, uid, type Algorithm, type Card, type Deck, type Doc, type DocPart, type Grade, type Prefs, type Review, type Suggestion } from "@kaytadan/core";
import { stamp } from "./clock";
import type { MediaRow } from "./media";

export interface KV {
  key: string;
  value: unknown;
  /** set on synced settings (prefs, look) */
  updatedAt?: number;
}

class KaytadanDB extends Dexie {
  decks!: Table<Deck, string>;
  cards!: Table<Card, string>;
  reviews!: Table<Review, string>;
  kv!: Table<KV, string>;
  /** dictionary/AI suggestions waiting for the user (kept on this device only) */
  suggestions!: Table<Suggestion, string>;
  /** pictures and recordings (e.g. from Anki decks), by SHA-256 */
  media!: Table<MediaRow, string>;
  /** materials kept in topics and their text */
  docs!: Table<Doc, string>;
  parts!: Table<DocPart, string>;
  constructor() {
    super("kaytadan");
    this.version(1).stores({
      decks: "id",
      cards: "id, deckId, due",
      reviews: "id, at, cardId, deckId",
      kv: "key",
    });
    // v2: updatedAt indexes let sync find what changed since the last upload
    this.version(2)
      .stores({
        decks: "id, updatedAt",
        cards: "id, deckId, due, updatedAt",
        reviews: "id, at, cardId, deckId, updatedAt",
        kv: "key",
      })
      .upgrade(async (tx) => {
        await tx.table("reviews").toCollection().modify((r: Review) => {
          if (r.updatedAt == null) r.updatedAt = r.at;
        });
        await tx.table("cards").toCollection().modify((c: Card) => {
          if (!c.ft) c.ft = { content: c.updatedAt, srs: c.updatedAt, deck: c.updatedAt, del: c.updatedAt };
        });
      });
    // v3: settings saved before sync existed get an (old) stamp so they are uploaded once
    this.version(3)
      .stores({})
      .upgrade(async (tx) => {
        await tx.table("kv").where("key").anyOf(["prefs", "look"]).modify((row: KV) => {
          if (row.updatedAt == null) row.updatedAt = 1;
        });
      });
    this.version(4).stores({ suggestions: "id, cardId, status" });
    this.version(5).stores({ media: "id, uploaded" });
    // v6: materials. An older app skipped them while downloading, so everything is downloaded once more
    this.version(6)
      .stores({ docs: "id, deckId, updatedAt", parts: "id, docId, updatedAt" })
      .upgrade(async (tx) => {
        await tx.table("kv").where("key").equals("sync.cursor").modify({ value: 0 });
      });
  }
}

export const db = new KaytadanDB();
export { uid, makeCard, editCard, touchCard, type WordInput } from "@kaytadan/core";

export interface AnswerUndo {
  before: Card;
  reviewId: string;
}

export async function answer(card: Card, grade: Grade, algorithm: Algorithm = "fsrs"): Promise<AnswerUndo> {
  const now = Date.now(); // real time: drives learning intervals
  const at = stamp(); // sync stamp
  const next = schedule(card, grade, now, algorithm);
  const reviewId = uid();
  await db.transaction("rw", db.cards, db.reviews, async () => {
    await db.cards.put(touchCard({ ...card, ...next }, ["srs"], at));
    await db.reviews.add({
      id: reviewId,
      cardId: card.id,
      deckId: card.deckId,
      grade,
      at: now,
      interval: next.interval,
      ease: next.ease,
      state: card.state,
      updatedAt: at,
    });
  });
  return { before: card, reviewId };
}

/** Restores the card's progress and marks the answer as undone (kept so the undo reaches other devices). */
export async function undoAnswer(u: AnswerUndo) {
  const now = stamp();
  await db.transaction("rw", db.cards, db.reviews, async () => {
    const current = await db.cards.get(u.before.id);
    const restored = { ...(current ?? u.before), ...pickSrs(u.before) };
    await db.cards.put(touchCard(restored, ["srs"], now));
    await db.reviews.update(u.reviewId, { deleted: true, updatedAt: now });
  });
}
const pickSrs = (c: Card) => ({
  state: c.state, due: c.due, interval: c.interval, ease: c.ease, reps: c.reps, lapses: c.lapses, step: c.step,
  stability: c.stability, difficulty: c.difficulty, lastReview: c.lastReview,
});

/** Soft-deletes or restores a card; the change syncs like any other edit. */
export async function setCardDeleted(id: string, deleted: boolean) {
  await db.transaction("rw", db.cards, async () => {
    const c = await db.cards.get(id);
    if (c) await db.cards.put(touchCard({ ...c, deleted: deleted || undefined }, ["del"], stamp()));
  });
}

export async function updateDeck(id: string, patch: Partial<Deck>) {
  await db.decks.update(id, { ...patch, updatedAt: stamp() });
}

export async function getPrefs(): Promise<Prefs> {
  const row = await db.kv.get("prefs");
  return { ...DEFAULT_PREFS, ...((row?.value as Partial<Prefs>) ?? {}) };
}
/** Read-modify-write in one transaction, so quick repeated taps don't overwrite each other. */
export async function setPrefs(patch: Partial<Prefs> | ((p: Prefs) => Partial<Prefs>)) {
  await db.transaction("rw", db.kv, async () => {
    const cur = await getPrefs();
    await db.kv.put({ key: "prefs", value: { ...cur, ...(typeof patch === "function" ? patch(cur) : patch) }, updatedAt: stamp() });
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
  /** absent in copies made before materials existed */
  docs?: Doc[];
  parts?: DocPart[];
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
    docs: await db.docs.toArray(),
    parts: await db.parts.toArray(),
  };
}

export async function importAll(b: Backup) {
  if (b?.app !== "kaytadan" || !Array.isArray(b.decks) || !Array.isArray(b.cards)) {
    throw new Error("Это не файл резервной копии Kaytadan");
  }
  // A restore means "make it like this": restored decks and cards get fresh stamps so they win on
  // every device; anything newer that only exists on the server comes back on the next download.
  const at = stamp();
  const cards = b.cards.map((c) => normalizeCard(c, at));
  await db.transaction("rw", [db.decks, db.cards, db.reviews, db.kv, db.docs, db.parts], async () => {
    await Promise.all([db.decks.clear(), db.cards.clear(), db.reviews.clear(), db.docs.clear(), db.parts.clear()]);
    await db.docs.bulkPut((b.docs ?? []).map((d) => ({ ...d, updatedAt: at })));
    await db.parts.bulkPut((b.parts ?? []).map((p) => ({ ...p, updatedAt: at })));
    await db.decks.bulkPut(b.decks.map((d) => ({ ...d, updatedAt: at })));
    await db.cards.bulkPut(cards);
    await db.reviews.bulkPut((b.reviews ?? []).map((r) => ({ ...r, updatedAt: r.updatedAt ?? r.at })));
    await db.kv.put({ key: "prefs", value: b.prefs ?? DEFAULT_PREFS, updatedAt: at });
    for (const key of ["sync.pushedAt", "sync.syncedAt", "sync.cursor"]) await db.kv.put({ key, value: 0 });
  });
}

/** Cards from old backups may miss newer fields; fill them in so the record is valid everywhere. */
function normalizeCard(c: Card, at: number): Card {
  const fieldSource = c.fieldSource && typeof c.fieldSource === "object" ? c.fieldSource : {};
  return {
    ...c,
    fieldSource,
    locked: Array.isArray(c.locked) ? c.locked : [],
    missing: Array.isArray(c.missing) ? c.missing : OPTIONAL_FIELDS.filter((f) => !c[f]),
    updatedAt: at,
    ft: { content: at, srs: at, deck: at, del: at },
  };
}

export async function wipeAll() {
  await db.transaction("rw", [db.decks, db.cards, db.reviews, db.kv, db.suggestions, db.docs, db.parts], async () => {
    await Promise.all([db.docs.clear(), db.parts.clear(), db.decks.clear(), db.cards.clear(), db.reviews.clear(), db.kv.clear(), db.suggestions.clear()]);
  });
}
