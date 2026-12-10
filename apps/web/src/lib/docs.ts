import { useLiveQuery } from "dexie-react-hooks";
import { locate, MAX_PARTS, parseSource, sourceRef, type Card, type Doc, type DocPart, type SourceHints, type SourceRef, type Summary } from "@kaytadan/core";
import { db, uid } from "./db";
import { clip, LIMITS, stamp } from "./clock";

/** A material that is kept together with the cards made from it. */
export interface Keep {
  name: string;
  /** the whole text, see splitDoc */
  parts: string[];
  /** which part the AI has read */
  part: number;
  /** set when the material is already in a topic */
  id?: string;
  summary?: Summary;
}

const partId = (doc: string, i: number) => `${doc}:${i}`;
/** pasted text has no file name: its first line says what it is about */
function firstLine(text: string): string {
  const line = text.split("\n")[0].trim();
  return line.length > 60 ? `${line.slice(0, 60).replace(/\s+\S*$/, "")}…` : line || "Материал";
}
/** what a transaction that saves cards together with their material works with */
export const KEEP_TABLES = [db.decks, db.cards, db.docs, db.parts];

/**
 * Puts the material into the topic (once, even if the same text is added again) and returns
 * what finds the paragraph for a card. Call inside a transaction over KEEP_TABLES.
 */
export async function keepMaterial(k: Keep, deckId: string): Promise<(h: SourceHints) => string | undefined> {
  const now = stamp();
  const parts = k.parts.slice(0, MAX_PARTS);
  let id = k.id;
  if (!id) {
    for (const d of await db.docs.where("deckId").equals(deckId).filter((d) => !d.deleted && d.parts === parts.length).toArray()) {
      if ((await db.parts.get(partId(d.id, 0)))?.text === parts[0]) id = d.id;
    }
  }
  if (!id) {
    const doc: Doc = {
      id: uid(), deckId, name: clip(k.name.trim(), LIMITS.deckName) || firstLine(parts[0] ?? ""),
      chars: parts.reduce((n, p) => n + p.length, 0), parts: parts.length, createdAt: now, updatedAt: now,
    };
    id = doc.id;
    await db.docs.add(doc);
    await db.parts.bulkAdd(parts.map((text, i): DocPart => ({ id: partId(doc.id, i), docId: doc.id, i, text, updatedAt: now })));
  }
  if (k.summary) await db.parts.update(partId(id, k.part), { summary: k.summary, updatedAt: now });
  const doc = id, pars = parts[k.part]?.split("\n") ?? [];
  return (h) => {
    const par = locate(pars, h);
    return par < 0 ? undefined : sourceRef({ doc, part: k.part, par });
  };
}

export const saveSummary = (doc: string, i: number, summary: Summary) => db.parts.update(partId(doc, i), { summary, updatedAt: stamp() });
export const updateDoc = (id: string, patch: Partial<Doc>) => db.docs.update(id, { ...patch, updatedAt: stamp() });

/** The text of materials deleted more than a day ago (alone or with their topic) is cleared: until then a deletion can be undone. */
export async function clearDeletedDocs() {
  const day = Date.now() - 86_400_000;
  const topics = new Set(await db.decks.filter((d) => !!d.deleted && d.updatedAt < day).primaryKeys());
  const docs = await db.docs.filter((d) => (d.deleted ? d.updatedAt < day : topics.has(d.deckId))).toArray();
  if (!docs.length) return;
  const at = stamp();
  const old = docs.map((d) => d.id);
  await db.docs.bulkUpdate(docs.filter((d) => !d.deleted).map((d) => ({ key: d.id, changes: { deleted: true, updatedAt: at } })));
  await db.parts.where("docId").anyOf(old).filter((p) => !p.deleted).modify((p) => {
    p.text = "";
    delete p.summary;
    p.deleted = true;
    p.updatedAt = at;
  });
}

export interface DocRow { doc: Doc; cards: number; summary: boolean }
/** Materials of a topic, the newest first. */
export function useDocs(deckId: string): DocRow[] | undefined {
  return useLiveQuery(async () => {
    const docs = await db.docs.where("deckId").equals(deckId).filter((d) => !d.deleted).toArray();
    if (!docs.length) return [];
    const withSummary = new Set((await db.parts.where("docId").anyOf(docs.map((d) => d.id)).filter((p) => !!p.summary).toArray()).map((p) => p.docId));
    const n = new Map<string, number>();
    await db.cards.filter((c) => !!c.src && !c.deleted).each((c) => {
      const d = parseSource(c.src)?.doc;
      if (d) n.set(d, (n.get(d) ?? 0) + 1);
    });
    return docs
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((doc) => ({ doc, cards: n.get(doc.id) ?? 0, summary: withSummary.has(doc.id) }));
  }, [deckId]);
}

/** Cards made from a material, or from one part of it. */
export const cardsFrom = (docId: string, part?: number): Promise<Card[]> =>
  db.cards.filter((c) => !c.deleted && !!c.src?.startsWith(part === undefined ? `${docId}:` : `${partId(docId, part)}:`)).toArray();

export interface Source { ref: SourceRef; doc: Doc; pars: string[] }
/** The place in a material the card was made from; undefined when there is none or the material is gone. */
export function useSource(card: Card): Source | undefined {
  return useLiveQuery(async () => {
    const ref = parseSource(card.src);
    if (!ref) return undefined;
    const [doc, part] = await Promise.all([db.docs.get(ref.doc), db.parts.get(partId(ref.doc, ref.part))]);
    const pars = part && !part.deleted ? part.text.split("\n") : [];
    return doc && !doc.deleted && pars[ref.par] ? { ref, doc, pars } : undefined;
  }, [card.src]);
}
