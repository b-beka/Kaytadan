import { CONTENT_FIELDS, OPTIONAL_FIELDS, SOURCED_FIELDS, type Card, type CardGroup, type CardState, type Deck, type Doc, type DocPart, type FieldSource, type OptionalField, type Review, type SourcedField } from "./types.ts";
import { isSummary } from "./docs.ts";
import { isLesson } from "./lesson.ts";

// Sync model: every record is replicated as a whole JSON object. Merging is deterministic —
// merge(a, b) and merge(b, a) give the same result — so all devices and the server converge.

export type SyncKind = "deck" | "card" | "review" | "setting" | "doc" | "part";
export const SYNC_KINDS: SyncKind[] = ["deck", "card", "review", "setting", "doc", "part"];

/** Synced settings (daily limit, look…) are small records keyed by name. */
export interface SettingRecord {
  id: string;
  value: unknown;
  updatedAt: number;
}

export type SyncData = Deck | Card | Review | SettingRecord | Doc | DocPart;
export interface SyncChange {
  kind: SyncKind;
  id: string;
  data: SyncData;
}

/** JSON with sorted keys, so equal objects always serialize the same way. */
export function stableJson(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

/** Picks the newer side; on equal times the larger JSON wins, so the choice never depends on order. */
function newer<T>(ta: number, a: T, tb: number, b: T): T {
  if (ta !== tb) return tb > ta ? b : a;
  return stableJson(b) > stableJson(a) ? b : a;
}

/**
 * Rank of a field version: a value the user typed (or an older value with no recorded source)
 * outranks dictionary/AI data and empty values, whatever the times. Rank is a property of the
 * version itself, so merging stays order-independent.
 */
const rank = (v: unknown, s: string | null) => (v != null && v !== "" && (s === "user" || s === null) ? 2 : 1);

const SRS = ["state", "due", "interval", "ease", "reps", "lapses", "step", "stability", "difficulty", "lastReview"] as const;
const pickFields = <K extends keyof Card>(c: Card, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, c[k]])) as Pick<Card, K>;

/** Change time of one field or part; older cards fall back to their "content" time, then updatedAt. */
export function cardTime(c: Card, key: CardGroup): number {
  const t = c.ft ?? {};
  const fallback = (CONTENT_FIELDS as readonly string[]).includes(key) ? (t.content ?? c.updatedAt) : c.updatedAt;
  return t[key] ?? fallback;
}

/**
 * Per-field merge: every text field, the learning progress, the deck and the deleted flag
 * each keep their newest version. A field's source and lock follow the version that won.
 */
export function mergeCard(a: Card, b: Card): Card {
  const out: Card = { ...a, fieldSource: {}, locked: [] };
  const ft: Partial<Record<CardGroup, number>> = {};
  for (const f of CONTENT_FIELDS) {
    const ta = cardTime(a, f), tb = cardTime(b, f);
    const sourced = (SOURCED_FIELDS as readonly string[]).includes(f);
    const va = { v: a[f] ?? null, s: sourced ? (a.fieldSource?.[f as SourcedField] ?? null) : "user", l: a.locked?.includes(f as OptionalField) };
    const vb = { v: b[f] ?? null, s: sourced ? (b.fieldSource?.[f as SourcedField] ?? null) : "user", l: b.locked?.includes(f as OptionalField) };
    const ra = rank(va.v, va.s), rb = rank(vb.v, vb.s);
    const winner = ra !== rb ? (rb > ra ? vb : va) : newer(ta, va, tb, vb);
    (out as unknown as Record<string, unknown>)[f] = winner.v ?? undefined;
    if (sourced && winner.s && winner.v != null) out.fieldSource[f as SourcedField] = winner.s as FieldSource;
    if ((OPTIONAL_FIELDS as readonly string[]).includes(f) && winner.l) out.locked.push(f as OptionalField);
    ft[f] = Math.max(ta, tb);
  }
  for (const k of ["srs", "deck", "del"] as const) ft[k] = Math.max(cardTime(a, k), cardTime(b, k));
  ft.content = Math.max(cardTime(a, "content"), cardTime(b, "content"));
  const srs = newer(cardTime(a, "srs"), pickFields(a, SRS), cardTime(b, "srs"), pickFields(b, SRS));
  const deckId = newer(cardTime(a, "deck"), a.deckId, cardTime(b, "deck"), b.deckId);
  const deleted = newer(cardTime(a, "del"), !!a.deleted, cardTime(b, "del"), !!b.deleted);
  Object.assign(out, srs, {
    // a lesson is never edited: whichever side has it
    ...((a.lesson ?? b.lesson) ? { lesson: a.lesson ?? b.lesson } : {}),
    deckId,
    deleted: deleted || undefined,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    missing: OPTIONAL_FIELDS.filter((f) => !out[f]),
    ft,
  });
  for (const k of Object.keys(out) as (keyof Card)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** Answers never change; the only edit is "undone", and an undo stays undone. */
export function mergeReview(a: Review, b: Review): Review {
  const base = newer(a.at, a, b.at, b);
  const out: Review = { ...base, updatedAt: Math.max(a.updatedAt ?? a.at, b.updatedAt ?? b.at) };
  if (a.deleted || b.deleted) out.deleted = true;
  return out;
}

const lww = <T extends { updatedAt: number }>(a: T, b: T): T => newer(a.updatedAt, a, b.updatedAt, b);

export function mergeRecord(kind: SyncKind, a: SyncData | undefined, b: SyncData): SyncData {
  if (!a) return b;
  if (kind === "card") return mergeCard(a as Card, b as Card);
  if (kind === "review") return mergeReview(a as Review, b as Review);
  return lww(a as Deck | SettingRecord | Doc | DocPart, b as Deck | SettingRecord | Doc | DocPart);
}

const isStr = (v: unknown, max = 10_000) => typeof v === "string" && v.length <= max;
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const STATES: CardState[] = ["new", "learn", "rev"];

/** Largest synced record, as JSON. A card with long notes is ~2 KB; this leaves plenty of room. */
export const MAX_RECORD_BYTES = 16 * 1024;
/** A part of a material: up to 12 000 characters of text and its summary. */
export const MAX_PART_BYTES = 64 * 1024;

/** Shape and size check for records coming from another device; rejects anything that would break the app. */
export function isValidRecord(kind: SyncKind, id: string, d: unknown): d is SyncData {
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  if (stableJson(d).length > (kind === "part" ? MAX_PART_BYTES : MAX_RECORD_BYTES)) return false;
  const r = d as Record<string, unknown>;
  if (r.id !== id || !isStr(id, 64)) return false;
  switch (kind) {
    case "deck":
      return isStr(r.name, 200) && isNum(r.createdAt) && isNum(r.updatedAt) && (r.exam === undefined || isStr(r.exam, 10)) && (r.group === undefined || isStr(r.group, 60));
    case "card":
      return isStr(r.word, 500) && isStr(r.deckId, 64) && STATES.includes(r.state as CardState) &&
        [r.due, r.interval, r.ease, r.reps, r.lapses, r.step, r.createdAt, r.updatedAt].every(isNum) &&
        Array.isArray(r.locked) && Array.isArray(r.missing) && typeof r.fieldSource === "object" && (r.lesson === undefined || isLesson(r.lesson));
    case "review":
      return isStr(r.cardId, 64) && isStr(r.deckId, 64) && [0, 1, 2, 3].includes(r.grade as number) &&
        isNum(r.at) && isNum(r.interval) && isNum(r.ease) && STATES.includes(r.state as CardState);
    case "setting":
      return isNum(r.updatedAt) && "value" in r;
    case "doc":
      return isStr(r.deckId, 64) && isStr(r.name, 200) && [r.chars, r.parts, r.createdAt, r.updatedAt].every(isNum);
    case "part":
      return isStr(r.docId, 64) && isStr(r.text, 20_000) && isNum(r.i) && isNum(r.updatedAt) && (r.summary === undefined || isSummary(r.summary));
    default:
      return false; // a kind from a newer version of the app
  }
}

/** The time a record last changed, used to find what a device still has to send. */
export const recordTime = (kind: SyncKind, d: SyncData): number =>
  kind === "review" ? ((d as Review).updatedAt ?? (d as Review).at) : (d as { updatedAt: number }).updatedAt;
