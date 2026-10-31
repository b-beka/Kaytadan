import type { Card, CardGroup, CardState, Deck, Review } from "./types.ts";

// Sync model: every record is replicated as a whole JSON object. Merging is deterministic —
// merge(a, b) and merge(b, a) give the same result — so all devices and the server converge.

export type SyncKind = "deck" | "card" | "review" | "setting";
export const SYNC_KINDS: SyncKind[] = ["deck", "card", "review", "setting"];

/** Synced settings (daily limit, look…) are small records keyed by name. */
export interface SettingRecord {
  id: string;
  value: unknown;
  updatedAt: number;
}

export type SyncData = Deck | Card | Review | SettingRecord;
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

const CONTENT = ["word", "translation", "ipa", "pos", "example", "note", "falseFriend", "level", "fieldSource", "locked", "missing"] as const;
const SRS = ["state", "due", "interval", "ease", "reps", "lapses", "step"] as const;
const pickFields = <K extends keyof Card>(c: Card, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, c[k]])) as Pick<Card, K>;

export function cardTimes(c: Card): Record<CardGroup, number> {
  const t = c.ft ?? {};
  return { content: t.content ?? c.updatedAt, srs: t.srs ?? c.updatedAt, deck: t.deck ?? c.updatedAt, del: t.del ?? c.updatedAt };
}

/** Field-group merge: content, learning progress, deck and deletion each keep their newest version. */
export function mergeCard(a: Card, b: Card): Card {
  const ta = cardTimes(a), tb = cardTimes(b);
  const content = newer(ta.content, pickFields(a, CONTENT), tb.content, pickFields(b, CONTENT));
  const srs = newer(ta.srs, pickFields(a, SRS), tb.srs, pickFields(b, SRS));
  const deckId = newer(ta.deck, a.deckId, tb.deck, b.deckId);
  const deleted = newer(ta.del, !!a.deleted, tb.del, !!b.deleted);
  const out: Card = {
    ...a,
    ...content,
    ...srs,
    deckId,
    deleted: deleted || undefined,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    ft: {
      content: Math.max(ta.content, tb.content),
      srs: Math.max(ta.srs, tb.srs),
      deck: Math.max(ta.deck, tb.deck),
      del: Math.max(ta.del, tb.del),
    },
  };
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
  return lww(a as Deck | SettingRecord, b as Deck | SettingRecord);
}

const isStr = (v: unknown, max = 10_000) => typeof v === "string" && v.length <= max;
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const STATES: CardState[] = ["new", "learn", "rev"];

/** Largest synced record, as JSON. A card with long notes is ~2 KB; this leaves plenty of room. */
export const MAX_RECORD_BYTES = 16 * 1024;

/** Shape and size check for records coming from another device; rejects anything that would break the app. */
export function isValidRecord(kind: SyncKind, id: string, d: unknown): d is SyncData {
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  if (stableJson(d).length > MAX_RECORD_BYTES) return false;
  const r = d as Record<string, unknown>;
  if (r.id !== id || !isStr(id, 64)) return false;
  switch (kind) {
    case "deck":
      return isStr(r.name, 200) && isNum(r.createdAt) && isNum(r.updatedAt);
    case "card":
      return isStr(r.word, 500) && isStr(r.deckId, 64) && STATES.includes(r.state as CardState) &&
        [r.due, r.interval, r.ease, r.reps, r.lapses, r.step, r.createdAt, r.updatedAt].every(isNum) &&
        Array.isArray(r.locked) && Array.isArray(r.missing) && typeof r.fieldSource === "object";
    case "review":
      return isStr(r.cardId, 64) && isStr(r.deckId, 64) && [0, 1, 2, 3].includes(r.grade as number) &&
        isNum(r.at) && isNum(r.interval) && isNum(r.ease) && STATES.includes(r.state as CardState);
    case "setting":
      return isNum(r.updatedAt) && "value" in r;
  }
}

/** The time a record last changed, used to find what a device still has to send. */
export const recordTime = (kind: SyncKind, d: SyncData): number =>
  kind === "review" ? ((d as Review).updatedAt ?? (d as Review).at) : (d as { updatedAt: number }).updatedAt;
