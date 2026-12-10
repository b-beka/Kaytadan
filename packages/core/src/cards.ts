import { newSrs } from "./srs.ts";
import { OPTIONAL_FIELDS, SOURCED_FIELDS, type Card, type CardGroup, type FieldSource, type OptionalField } from "./types.ts";

export type WordInput = { word: string } & Partial<Record<OptionalField | "note" | "falseFriend" | "wrong" | "usage" | "src", string>>;

export const uid = () => crypto.randomUUID();
const clean = (v: string | undefined) => v?.trim() || undefined;
/** wrong test answers: one per line, no blanks or repeats */
export const cleanWrong = (v: string | undefined) =>
  [...new Set((v ?? "").split("\n").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean))].join("\n") || undefined;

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
  if (clean(w.note)) fieldSource.note = source;
  if (clean(w.falseFriend)) fieldSource.falseFriend = source;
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
    ...(cleanWrong(w.wrong) ? { wrong: cleanWrong(w.wrong) } : {}),
    ...(w.src ? { src: w.src } : {}),
    ...newSrs(now),
    fieldSource,
    locked,
    missing,
    createdAt: now,
    updatedAt: now,
    ft: { content: now, srs: now, deck: now, del: now },
  };
}

/** AI sentences were written for the old word, translation or example: drop them, new ones will be made. */
export function dropAiUsage(next: Card, changed: CardGroup[]): void {
  if (next.fieldSource.usage !== "ai") return;
  next.usage = undefined;
  next.fieldSource = { ...next.fieldSource };
  delete next.fieldSource.usage;
  if (!changed.includes("usage")) changed.push("usage");
}

/** Marks which fields or parts of a card changed now, so sync knows what to keep on each side. */
export function touchCard(card: Card, keys: CardGroup[], now: number): Card {
  const u = card.updatedAt;
  const ft: Partial<Record<CardGroup, number>> = { content: u, srs: u, deck: u, del: u, ...card.ft };
  for (const k of keys) ft[k] = now;
  return { ...card, updatedAt: now, ft };
}

/**
 * Applies a hand edit: changed fields become the user's and are locked against automatic enrichment.
 * When the word itself changes, dictionary/AI data described the old word — it is cleared and the
 * card is looked up again.
 */
export function editCard(card: Card, w: WordInput, now: number): Card {
  const next: Card = { ...card };
  const changed: CardGroup[] = [];
  const fieldSource = { ...card.fieldSource };
  const word = w.word.trim();
  if (word !== card.word) {
    next.word = word;
    changed.push("word");
    for (const f of SOURCED_FIELDS) {
      if (fieldSource[f] === "dict" || fieldSource[f] === "ai") {
        next[f] = undefined;
        delete fieldSource[f];
        changed.push(f);
      }
    }
    if (next.audioUrl) {
      next.audioUrl = undefined;
      changed.push("audioUrl");
    }
    next.enrichedAt = undefined;
    changed.push("enrichedAt");
  }
  const note = clean(w.note);
  if (note !== next.note) {
    next.note = note;
    if (note) fieldSource.note = "user";
    else delete fieldSource.note;
    changed.push("note");
  }
  // only forms that show the wrong answers send them; others leave them as they are
  if (w.wrong !== undefined) {
    const wrong = cleanWrong(w.wrong);
    if (wrong !== next.wrong) {
      next.wrong = wrong;
      changed.push("wrong");
    }
  }
  // same as above: only the form that shows the sentences sends them
  if (w.usage !== undefined && w.usage.trim() !== (card.usage ?? "")) {
    next.usage = w.usage.trim();
    fieldSource.usage = "user";
    changed.push("usage");
  }
  const locked = new Set(card.locked);
  for (const f of OPTIONAL_FIELDS) {
    const v = clean(w[f]);
    if (v === next[f]) continue;
    next[f] = v;
    changed.push(f);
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
  if (changed.includes("translation") || changed.includes("example")) dropAiUsage(next, changed);
  return touchCard(next, changed, now);
}
