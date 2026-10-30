import { newSrs } from "./srs";
import { OPTIONAL_FIELDS, type Card, type FieldSource, type OptionalField } from "./types";

export type WordInput = { word: string } & Partial<Record<OptionalField | "note" | "falseFriend", string>>;

export const uid = () => crypto.randomUUID();
const clean = (v: string | undefined) => v?.trim() || undefined;

export function makeCard(deckId: string, w: WordInput, now: number, source: FieldSource = "user"): Card {
  const fieldSource: Card["fieldSource"] = {};
  const locked: OptionalField[] = [];
  const missing: OptionalField[] = [];
  for (const f of OPTIONAL_FIELDS) {
    if (clean(w[f])) {
      fieldSource[f] = source;
      if (source === "user") locked.push(f);
    } else missing.push(f);
  }
  return {
    id: uid(),
    deckId,
    word: w.word.trim(),
    translation: clean(w.translation),
    ipa: clean(w.ipa),
    pos: clean(w.pos),
    example: clean(w.example),
    note: clean(w.note),
    falseFriend: clean(w.falseFriend),
    ...newSrs(now),
    fieldSource,
    locked,
    missing,
    createdAt: now,
    updatedAt: now,
  };
}

/** Applies a hand edit: changed fields become the user's and are locked against automatic enrichment. */
export function editCard(card: Card, w: WordInput, now: number): Card {
  const next: Card = { ...card, word: w.word.trim(), note: clean(w.note), updatedAt: now };
  const fieldSource = { ...card.fieldSource };
  const locked = new Set(card.locked);
  for (const f of OPTIONAL_FIELDS) {
    const v = clean(w[f]);
    if (v === card[f]) continue;
    next[f] = v;
    if (v) {
      fieldSource[f] = "user";
      locked.add(f);
    } else {
      delete fieldSource[f];
      locked.delete(f);
    }
  }
  next.fieldSource = fieldSource;
  next.locked = [...locked];
  next.missing = OPTIONAL_FIELDS.filter((f) => !next[f]);
  return next;
}
