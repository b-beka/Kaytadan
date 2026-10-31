export type CardState = "new" | "learn" | "rev";
/** 0 = Снова, 1 = Трудно, 2 = Хорошо, 3 = Легко */
export type Grade = 0 | 1 | 2 | 3;
export type FieldSource = "user" | "dict" | "ai";

/** Fields of a card that can be filled in later (by hand, a dictionary or AI). */
export const OPTIONAL_FIELDS = ["translation", "ipa", "pos", "example"] as const;
export type OptionalField = (typeof OPTIONAL_FIELDS)[number];

export interface Deck {
  id: string;
  name: string;
  /** speech language for the words, e.g. "en-US", "kk-KZ" */
  lang?: string;
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
  deleted?: boolean;
}

export interface SrsFields {
  state: CardState;
  /** ms timestamp when the card is due */
  due: number;
  /** current interval in days (0 for cards that never graduated) */
  interval: number;
  ease: number;
  reps: number;
  lapses: number;
  /** index of the current learning step */
  step: number;
}

export interface Card extends SrsFields {
  id: string;
  deckId: string;
  word: string;
  translation?: string;
  ipa?: string;
  pos?: string;
  example?: string;
  note?: string;
  falseFriend?: string;
  level?: string;
  fieldSource: Partial<Record<OptionalField, FieldSource>>;
  /** fields edited by hand: automatic enrichment never overwrites them */
  locked: OptionalField[];
  /** fields still empty, waiting for enrichment */
  missing: OptionalField[];
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
  /** when each part of the card last changed — lets two devices edit different parts without conflict */
  ft?: Partial<Record<CardGroup, number>>;
}

/** content = word and its fields, srs = learning progress, deck = which deck, del = deleted flag */
export type CardGroup = "content" | "srs" | "deck" | "del";

export interface Review {
  id: string;
  cardId: string;
  deckId: string;
  grade: Grade;
  at: number;
  /** interval in days after this answer */
  interval: number;
  ease: number;
  /** card state before the answer */
  state: CardState;
  updatedAt?: number;
  /** set when the answer was undone; kept so the undo reaches other devices */
  deleted?: boolean;
}

export interface Prefs {
  dailyNew: number;
  reverse: boolean;
  autoAudio: boolean;
  haptics: boolean;
  speechLang: string;
}

export const DEFAULT_PREFS: Prefs = {
  dailyNew: 10,
  reverse: false,
  autoAudio: false,
  haptics: true,
  speechLang: "en-US",
};
