import { dropAiUsage, touchCard } from "./cards.ts";
import type { Card, CardGroup, OptionalField } from "./types.ts";

/** What the server found about a word in dictionaries and (optionally) the local AI. */
export interface DictResult {
  word: string;
  lang: string;
  ipa?: string;
  pos?: string;
  example?: string;
  audioUrl?: string;
  /** short meaning from a dictionary (usually in English) */
  meaning?: string;
  /** translation into the user's language (AI) */
  translation?: string;
  /** warning about a false friend (AI) */
  falseFriend?: string;
  /** probable correct spelling when the word looks misspelled (AI) */
  typo?: string;
  /** better translation when the existing one looks wrong (AI) */
  translationFix?: string;
  sources: string[];
  /** sources that could not be reached this time (outage, timeout) — the card should be retried soon */
  failed?: string[];
}

export type SuggestionField = "word" | "translation";
export interface Suggestion {
  id: string;
  cardId: string;
  field: SuggestionField;
  from: string;
  to: string;
  note: string;
  status: "open" | "accepted" | "rejected";
  createdAt: number;
}

const DAY = 86_400_000;
export const ENRICH_RETRY_DAYS = 30;

/** Never looked up, or looked up long ago and something is still missing. */
export function needsEnrichment(c: Card, now: number): boolean {
  if (c.deleted) return false;
  if (!c.enrichedAt) return true;
  return c.missing.length > 0 && now - c.enrichedAt > ENRICH_RETRY_DAYS * DAY;
}

/**
 * Fills only empty fields the user didn't fill themselves. Anything that would change existing
 * content (a spelling fix, a different translation) becomes a suggestion for the user to accept.
 */
export function applyEnrichment(card: Card, r: DictResult, now: number): { card: Card; suggestions: Omit<Suggestion, "id" | "createdAt" | "status">[] } {
  const next: Card = { ...card, fieldSource: { ...card.fieldSource } };
  const changed: CardGroup[] = ["enrichedAt"];
  const fill = (f: OptionalField, v: string | undefined, source: "dict" | "ai") => {
    if (!v || next[f] || card.locked.includes(f)) return;
    next[f] = v;
    next.fieldSource[f] = source;
    changed.push(f);
  };
  fill("ipa", r.ipa, "dict");
  fill("pos", r.pos, "dict");
  fill("example", r.example, "dict");
  fill("translation", r.translation, "ai");
  if (r.audioUrl && !next.audioUrl) {
    next.audioUrl = r.audioUrl;
    changed.push("audioUrl");
  }
  if (r.meaning && !next.note) {
    next.note = r.meaning;
    next.fieldSource.note = "dict";
    changed.push("note");
  }
  if (r.falseFriend && !next.falseFriend) {
    next.falseFriend = r.falseFriend;
    next.fieldSource.falseFriend = "ai";
    changed.push("falseFriend");
  }
  // when a source was down, keep what was found but leave the card in the queue for a retry
  if (r.failed?.length) {
    changed.shift();
    next.enrichedAt = card.enrichedAt;
  } else next.enrichedAt = now;
  next.missing = next.missing.filter((f) => !next[f]);

  const suggestions: Omit<Suggestion, "id" | "createdAt" | "status">[] = [];
  if (r.typo && r.typo.trim().toLowerCase() !== card.word.trim().toLowerCase()) {
    suggestions.push({ cardId: card.id, field: "word", from: card.word, to: r.typo.trim(), note: "Возможно, опечатка в слове" });
  }
  if (r.translationFix && card.translation && r.translationFix.trim().toLowerCase() !== card.translation.trim().toLowerCase()) {
    suggestions.push({
      cardId: card.id,
      field: "translation",
      from: card.translation,
      to: r.translationFix.trim(),
      note: r.falseFriend ?? "Перевод, возможно, неточный",
    });
  }
  return { card: touchCard(next, changed, now), suggestions };
}

/** False when the card no longer has the value the suggestion was made for (edited since). */
export const suggestionFits = (card: Card, s: Pick<Suggestion, "field" | "from">) =>
  (s.field === "word" ? card.word : card.translation ?? "") === s.from;

/** The user accepted a suggestion: the new value counts as their own and is locked. */
export function acceptSuggestion(card: Card, s: Pick<Suggestion, "field" | "to">, now: number): Card {
  const next: Card = { ...card, fieldSource: { ...card.fieldSource } };
  if (s.field === "word") next.word = s.to;
  else {
    next.translation = s.to;
    next.fieldSource.translation = "user";
    if (!next.locked.includes("translation")) next.locked = [...next.locked, "translation"];
    next.missing = next.missing.filter((f) => f !== "translation");
  }
  const changed: CardGroup[] = [s.field];
  dropAiUsage(next, changed);
  return touchCard(next, changed, now);
}

const POS_RU: Record<string, string> = {
  noun: "сущ.", verb: "глагол", adjective: "прил.", adverb: "нареч.", interjection: "межд.", pronoun: "мест.",
  preposition: "предлог", conjunction: "союз", phrase: "фраза", numeral: "числ.", particle: "частица",
  determiner: "опред.", article: "артикль", "proper noun": "имя собств.", idiom: "идиома", prefix: "приставка", suffix: "суффикс",
};
/** Dictionary part-of-speech names → short Russian labels used in the app. */
export const posToRu = (p: string | undefined) => (p ? (POS_RU[p.toLowerCase()] ?? p.toLowerCase()) : undefined);
