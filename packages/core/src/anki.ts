import { unzipSync } from "fflate";
import { decompress as zstd } from "fzstd";
import { newSrs } from "./srs.ts";
import { OPTIONAL_FIELDS, type Card, type CardState, type Deck, type Grade, type Review, type SourcedField } from "./types.ts";

// Reader for Anki packages (.apkg / .colpkg). Two layouts exist:
// - older: collection.anki2 (or .anki21) = plain SQLite, "media" = JSON {"0": "file.mp3"}
// - newer (Anki 2.1.50+): collection.anki21b = zstd-compressed SQLite, "media" = zstd-compressed
//   protobuf list, and each media file is zstd-compressed too.
// The SQLite engine is passed in, so this works in the browser (sql.js) and in tests (node:sqlite).

export interface SqlDb {
  all(sql: string): Record<string, unknown>[];
  close(): void;
}
export type OpenSql = (bytes: Uint8Array) => Promise<SqlDb>;

export interface AnkiNotetype {
  id: string;
  name: string;
  fields: string[];
}
export interface AnkiNote {
  id: string;
  guid: string;
  mid: string;
  fields: string[];
  tags: string;
}
export interface AnkiCard {
  id: string;
  nid: string;
  did: string;
  ord: number;
  type: number;
  queue: number;
  due: number;
  ivl: number;
  factor: number;
  reps: number;
  lapses: number;
}
export interface AnkiRev {
  id: number;
  cid: string;
  ease: number;
  ivl: number;
  type: number;
  factor: number;
}
/** Limits that keep a huge or malicious package from exhausting the browser's memory. */
export const ANKI_MAX_COLLECTION_BYTES = 512 * 1024 * 1024;
export const ANKI_MAX_MEDIA_BYTES = 5 * 1024 * 1024;

export interface AnkiCollection {
  format: "anki2" | "anki21" | "anki21b";
  /** true when the scheduler had 3 buttons in learning (Anki v1/v2): there ease 3 meant "Easy" */
  threeButtonLearning: boolean;
  /** collection creation time, seconds — review due dates count days from it */
  crt: number;
  decks: Map<string, string>;
  notetypes: AnkiNotetype[];
  notes: AnkiNote[];
  cards: AnkiCard[];
  revlog: AnkiRev[];
  /** media file names available in the package */
  mediaNames: Set<string>;
  /** Unpacks the given media files (others stay compressed); oversized ones are left out. */
  extractMedia: (names: string[]) => Map<string, Uint8Array>;
}

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const isZstd = (b: Uint8Array) => ZSTD_MAGIC.every((m, i) => b[i] === m);
const unz = (b: Uint8Array) => (isZstd(b) ? zstd(b) : b);
const S = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const N = (v: unknown) => Number(v) || 0;

/** Minimal protobuf reader for the media list: repeated MediaEntry { string name = 1; ...; uint32 legacy_zip_filename = 255 }. */
function readMediaProto(buf: Uint8Array): { name: string; zipName: string }[] {
  let pos = 0;
  const varint = (b: Uint8Array, p: { i: number }) => {
    let r = 0, shift = 0, x: number;
    do {
      x = b[p.i++];
      r += (x & 0x7f) * 2 ** shift;
      shift += 7;
    } while (x & 0x80);
    return r;
  };
  const skip = (b: Uint8Array, p: { i: number }, wire: number) => {
    if (wire === 0) varint(b, p);
    else if (wire === 2) p.i += varint(b, p);
    else if (wire === 1) p.i += 8;
    else if (wire === 5) p.i += 4;
    else throw new Error("bad protobuf");
  };
  const out: { name: string; zipName: string }[] = [];
  const p = { i: 0 };
  while (p.i < buf.length) {
    const key = varint(buf, p);
    if (key >> 3 === 1 && (key & 7) === 2) {
      const len = varint(buf, p);
      const entry = buf.subarray(p.i, p.i + len);
      p.i += len;
      const q = { i: 0 };
      let name = "";
      let legacy: number | null = null;
      while (q.i < entry.length) {
        const k = varint(entry, q);
        const field = Math.floor(k / 8), wire = k & 7;
        if (field === 1 && wire === 2) {
          const l = varint(entry, q);
          name = new TextDecoder().decode(entry.subarray(q.i, q.i + l));
          q.i += l;
        } else if (field === 255 && wire === 0) legacy = varint(entry, q);
        else skip(entry, q, wire);
      }
      out.push({ name, zipName: String(legacy ?? out.length) });
    } else skip(buf, p, key & 7);
    pos = p.i;
  }
  void pos;
  return out;
}

export async function readApkg(bytes: Uint8Array, openSql: OpenSql): Promise<AnkiCollection> {
  let files: Record<string, Uint8Array>;
  let tooBig = false;
  try {
    // only the collection and the media list now; media files are unpacked later, in batches
    files = unzipSync(bytes, {
      filter: (f) => {
        if (!(f.name.startsWith("collection.") || f.name === "media")) return false;
        if (f.originalSize > ANKI_MAX_COLLECTION_BYTES) tooBig = true;
        return !tooBig;
      },
    });
  } catch {
    throw new Error("Это не файл колоды Anki (.apkg)");
  }
  if (tooBig) throw new Error("Коллекция слишком большая (больше 512 МБ)");
  const format = files["collection.anki21b"] ? "anki21b" : files["collection.anki21"] ? "anki21" : files["collection.anki2"] ? "anki2" : null;
  if (!format) throw new Error("В архиве нет коллекции Anki");
  const dbBytes = format === "anki21b" ? zstd(files["collection.anki21b"]) : files[`collection.${format}`];
  const db = await openSql(dbBytes);
  try {
    const tables = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => S(r.name)));
    const colRow = db.all("SELECT * FROM col LIMIT 1")[0] ?? {};
    const decks = new Map<string, string>();
    const notetypes: AnkiNotetype[] = [];
    if (tables.has("notetypes")) {
      // schema 18: separate tables; nested deck names are joined with \x1f
      for (const d of db.all("SELECT id, name FROM decks")) decks.set(S(d.id), S(d.name).split("\x1f").join("::"));
      const fields = db.all("SELECT ntid, ord, name FROM fields ORDER BY ntid, ord");
      for (const nt of db.all("SELECT id, name FROM notetypes")) {
        notetypes.push({ id: S(nt.id), name: S(nt.name), fields: fields.filter((f) => S(f.ntid) === S(nt.id)).map((f) => S(f.name)) });
      }
    } else {
      const models = JSON.parse(S(colRow.models) || "{}") as Record<string, { name: string; flds: { name: string; ord: number }[] }>;
      for (const [id, m] of Object.entries(models)) {
        notetypes.push({ id, name: m.name, fields: [...m.flds].sort((a, b) => a.ord - b.ord).map((f) => f.name) });
      }
      const dj = JSON.parse(S(colRow.decks) || "{}") as Record<string, { name: string }>;
      for (const [id, d] of Object.entries(dj)) decks.set(id, d.name);
    }
    const notes = db.all("SELECT id, guid, mid, flds, tags FROM notes").map((n) => ({ id: S(n.id), guid: S(n.guid) || S(n.id), mid: S(n.mid), fields: S(n.flds).split("\x1f"), tags: S(n.tags).trim() }));
    const cardCols = new Set(db.all("PRAGMA table_info(cards)").map((r) => S(r.name)));
    const odCols = cardCols.has("odid") ? ", odid, odue" : "";
    const cards = db.all(`SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses${odCols} FROM cards`).map((c) => {
      // a card sitting in a filtered deck keeps its real deck and due date in odid / odue
      const filtered = N(c.odid) !== 0;
      return {
        id: S(c.id), nid: S(c.nid), did: S(filtered ? c.odid : c.did), ord: N(c.ord), type: N(c.type), queue: N(c.queue),
        due: N(filtered && N(c.odue) ? c.odue : c.due), ivl: N(c.ivl), factor: N(c.factor), reps: N(c.reps), lapses: N(c.lapses),
      };
    });
    const revlog = tables.has("revlog")
      ? db.all("SELECT id, cid, ease, ivl, type, factor FROM revlog").map((r) => ({ id: N(r.id), cid: S(r.cid), ease: N(r.ease), ivl: N(r.ivl), type: N(r.type), factor: N(r.factor) }))
      : [];

    const zipOf = new Map<string, string>();
    const mediaFile = files["media"];
    if (mediaFile) {
      const list =
        format === "anki21b"
          ? readMediaProto(unz(mediaFile))
          : Object.entries(JSON.parse(new TextDecoder().decode(mediaFile) || "{}") as Record<string, string>).map(([zipName, name]) => ({ name, zipName }));
      for (const { name, zipName } of list) if (name) zipOf.set(name, zipName);
    }
    const extractMedia = (names: string[]) => {
      const want = new Map<string, string>();
      for (const n of names) {
        const z = zipOf.get(n);
        if (z) want.set(z, n);
      }
      const out = new Map<string, Uint8Array>();
      if (!want.size) return out;
      const got = unzipSync(bytes, { filter: (f) => want.has(f.name) && f.originalSize <= ANKI_MAX_MEDIA_BYTES });
      for (const [z, raw] of Object.entries(got)) {
        const data = unz(raw);
        if (data.length <= ANKI_MAX_MEDIA_BYTES) out.set(want.get(z)!, data);
      }
      return out;
    };
    // v1/v2 schedulers had 3 learning buttons; v3 has 4 everywhere
    const threeButtonLearning = !revlog.some((r) => (r.type === 0 || r.type === 2) && r.ease === 4);
    return { format, threeButtonLearning, crt: N(colRow.crt), decks, notetypes, notes, cards, revlog, mediaNames: new Set(zipOf.keys()), extractMedia };
  } finally {
    db.close();
  }
}

/* ---------- Converting to Kaytadan ---------- */

export type AnkiRole = "word" | "translation" | "example" | "ipa" | "note" | "audio" | "image" | "skip";
export const ANKI_ROLES: [AnkiRole, string][] = [
  ["word", "Слово"], ["translation", "Перевод"], ["example", "Пример"], ["ipa", "Транскрипция"],
  ["note", "Заметка"], ["audio", "Аудио"], ["image", "Картинка"], ["skip", "Пропустить"],
];

/** Guesses field roles from names (English and Russian), falling back to "first = word, second = translation". */
export function guessRoles(fields: string[]): AnkiRole[] {
  const rules: [RegExp, AnkiRole][] = [
    [/^(front|word|term|vocab|expression|слово|сөз|термин|лицевая)/i, "word"],
    [/(back|meaning|translation|definition|перевод|значение|аударма|оборот)/i, "translation"],
    [/(example|sentence|пример|мысал)/i, "example"],
    [/(ipa|pronunciation|phonetic|reading|транскрипц|произношение)/i, "ipa"],
    [/(audio|sound|аудио|звук)/i, "audio"],
    [/(image|picture|картинка|изображ)/i, "image"],
  ];
  const roles = fields.map((f) => rules.find(([re]) => re.test(f.trim()))?.[1] ?? "note");
  const used = new Set<AnkiRole>();
  // one word and one translation at most; the rest becomes notes
  const out = roles.map((r) => (r === "word" || r === "translation") && used.has(r) ? "note" : (used.add(r), r));
  if (!out.includes("word") && out.length) out[out.findIndex((r) => r === "note") >= 0 ? out.findIndex((r) => r === "note") : 0] = "word";
  if (!out.includes("translation")) {
    const i = out.findIndex((r) => r === "note");
    if (i >= 0) out[i] = "translation";
  }
  return out;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s: string) =>
  s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e.toLowerCase()] ?? m),
  );
/** Image file name from an src attribute: HTML entities decoded; %-escapes decoded when valid ("100%.jpg" stays as is). */
function imageName(src: string): string {
  const s = decodeEntities(src);
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
/** Anki fields are HTML: keep the text, turn breaks into spaces, pull out sound and image references. */
export function cleanField(html: string): { text: string; sounds: string[]; images: string[] } {
  const sounds = [...html.matchAll(/\[sound:([^\]]+)\]/g)].map((m) => m[1].trim());
  const images = [...html.matchAll(/<img[^>]*\bsrc\s*=\s*["']?([^"' >]+)/gi)].map((m) => imageName(m[1]));
  const text = html
    .replace(/\[sound:[^\]]+\]/g, " ")
    .replace(/<(br|\/div|\/p|\/li)[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "");
  return { text: decodeEntities(text).replace(/\s+/g, " ").trim(), sounds, images };
}

export interface AnkiImportResult {
  decks: Deck[];
  cards: Card[];
  reviews: Review[];
  /** media files the new cards refer to */
  mediaNames: string[];
  /** notes without a word */
  skipped: number;
  /** notes already imported earlier (same Anki note) */
  duplicates: number;
  /** suspended or buried in Anki — not imported */
  suspended: number;
}

const DAY = 86_400_000;

/**
 * Builds Kaytadan decks, cards and history. One card per Anki note (its first card's progress);
 * `mediaRef` turns an Anki media file name into the reference stored on the card.
 */
export function ankiToKaytadan(
  col: AnkiCollection,
  roles: Record<string, AnkiRole[]>,
  opts: { now: number; newId: () => string; mediaRef: (name: string) => string | undefined; lang?: string; existingOrigins?: Set<string> },
): AnkiImportResult {
  const { now, newId } = opts;
  const byNote = new Map<string, AnkiCard>();
  for (const c of col.cards) {
    const cur = byNote.get(c.nid);
    if (!cur || c.ord < cur.ord) byNote.set(c.nid, c);
  }
  const deckIds = new Map<string, string>();
  const decks: Deck[] = [];
  const deckFor = (did: string) => {
    let id = deckIds.get(did);
    if (!id) {
      id = newId();
      deckIds.set(did, id);
      const name = (col.decks.get(did) ?? "Anki").split("::").join(" › ").slice(0, 200);
      decks.push({ id, name, lang: opts.lang, createdAt: now + decks.length, updatedAt: now + decks.length });
    }
    return id;
  };

  const cards: Card[] = [];
  const cardIdOf = new Map<string, string>();
  const mediaNames = new Set<string>();
  let skipped = 0, duplicates = 0, suspended = 0;
  const ntById = new Map(col.notetypes.map((n) => [n.id, n]));
  const newOrder = [...col.notes].sort((a, b) => (byNote.get(a.id)?.due ?? 0) - (byNote.get(b.id)?.due ?? 0));

  const total = newOrder.length;
  newOrder.forEach((note, i) => {
    const origin = `anki:${note.guid}`;
    if (opts.existingOrigins?.has(origin)) {
      duplicates++;
      return;
    }
    const first = byNote.get(note.id);
    if (first && first.queue < 0) {
      suspended++;
      return;
    }
    const nt = ntById.get(note.mid);
    const r = roles[note.mid] ?? guessRoles(nt?.fields ?? note.fields.map((_, k) => `Field ${k + 1}`));
    const acc: Partial<Record<AnkiRole, string[]>> = {};
    let audio: string | undefined, image: string | undefined;
    note.fields.forEach((html, k) => {
      const role = r[k] ?? "skip";
      const f = cleanField(html);
      for (const s of f.sounds) {
        mediaNames.add(s);
        audio ??= opts.mediaRef(s);
      }
      if (role !== "audio") for (const im of f.images) {
        mediaNames.add(im);
        image ??= opts.mediaRef(im);
      }
      if (role === "skip" || role === "audio" || role === "image" || !f.text) return;
      (acc[role] ??= []).push(f.text);
    });
    const word = acc.word?.join(" ").slice(0, 500);
    const ac = byNote.get(note.id);
    if (!word || !ac) {
      skipped++;
      return;
    }
    const t = now - (total - i); // keeps Anki's order for new cards, never in the future
    const card: Card = {
      id: newId(),
      deckId: deckFor(ac.did),
      word,
      translation: acc.translation?.join("; ").slice(0, 2000),
      example: acc.example?.join(" ").slice(0, 2000),
      ipa: acc.ipa?.join(" ").slice(0, 200),
      note: [acc.note?.join(" · "), note.tags && `#${note.tags.split(/\s+/).join(" #")}`].filter(Boolean).join(" ").slice(0, 2000) || undefined,
      audioUrl: audio,
      image,
      origin,
      ...srsFromAnki(ac, col.crt, t),
      fieldSource: {},
      locked: [],
      missing: [],
      createdAt: t,
      updatedAt: t,
      ft: { content: t, srs: t, deck: t, del: t },
    };
    for (const f of ["translation", "example", "ipa", "note"] as SourcedField[]) {
      if (card[f]) card.fieldSource[f] = "user";
    }
    card.locked = OPTIONAL_FIELDS.filter((f) => !!card[f]);
    card.missing = OPTIONAL_FIELDS.filter((f) => !card[f]);
    for (const k of Object.keys(card) as (keyof Card)[]) if (card[k] === undefined) delete card[k];
    cards.push(card);
    cardIdOf.set(ac.id, card.id);
  });

  const cardById = new Map(cards.map((c) => [c.id, c]));
  const reviews: Review[] = [];
  for (const rv of col.revlog) {
    const cid = cardIdOf.get(rv.cid);
    if (!cid || rv.ease < 1) continue;
    const state: CardState = rv.type === 1 || rv.type === 3 ? "rev" : rv.type === 0 ? "new" : "learn";
    reviews.push({
      id: newId(),
      cardId: cid,
      deckId: cardById.get(cid)!.deckId,
      grade: gradeFromAnki(rv, col.threeButtonLearning),
      at: rv.id,
      interval: rv.ivl > 0 ? rv.ivl : 0,
      ease: rv.factor ? rv.factor / 1000 : 2.5,
      state,
      updatedAt: rv.id,
    });
  }
  return { decks, cards, reviews, mediaNames: [...mediaNames], skipped, duplicates, suspended };
}

/** Anki ease 1–4 → our grade 0–3; in 3-button learning steps (old schedulers) ease 2 = Good, 3 = Easy. */
function gradeFromAnki(rv: AnkiRev, threeButtonLearning: boolean): Grade {
  if (threeButtonLearning && (rv.type === 0 || rv.type === 2)) return (rv.ease === 1 ? 0 : rv.ease === 2 ? 2 : 3) as Grade;
  return Math.min(3, Math.max(0, rv.ease - 1)) as Grade;
}

/** Anki scheduling → ours: review cards keep interval, ease and due date; learning cards stay in learning. */
export function srsFromAnki(c: AnkiCard, crt: number, now: number) {
  const base = newSrs(now);
  if (c.type === 2) {
    return { ...base, state: "rev" as const, interval: Math.max(1, c.ivl), ease: c.factor ? Math.max(1.3, c.factor / 1000) : 2.5, due: (crt + c.due * 86400) * 1000, reps: c.reps, lapses: c.lapses };
  }
  if (c.type === 1 || c.type === 3) {
    const due = c.due > 1e9 ? c.due * 1000 : (crt + c.due * 86400) * 1000;
    return { ...base, state: "learn" as const, interval: c.type === 3 ? Math.max(1, c.ivl) : 0, ease: c.factor ? Math.max(1.3, c.factor / 1000) : 2.5, due, reps: c.reps, lapses: c.lapses };
  }
  return { ...base, reps: 0, lapses: 0 };
}
export const ANKI_DAY = DAY;
