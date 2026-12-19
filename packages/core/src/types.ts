import type { Summary } from "./docs.ts";
import type { CourseLang, Lesson } from "./lesson.ts";

export type CardState = "new" | "learn" | "rev";
/** 0 = Снова, 1 = Трудно, 2 = Хорошо, 3 = Легко */
export type Grade = 0 | 1 | 2 | 3;
export type FieldSource = "user" | "dict" | "ai";
/** Fields whose origin is tracked: what the user typed always beats dictionary/AI data. */
export const SOURCED_FIELDS = ["translation", "ipa", "pos", "example", "note", "falseFriend", "usage"] as const;
export type SourcedField = (typeof SOURCED_FIELDS)[number];

/** Fields of a card that can be filled in later (by hand, a dictionary or AI). */
export const OPTIONAL_FIELDS = ["translation", "ipa", "pos", "example"] as const;
export type OptionalField = (typeof OPTIONAL_FIELDS)[number];

export interface Deck {
  id: string;
  name: string;
  /** speech language for the words, e.g. "en-US", "kk-KZ" */
  lang?: string;
  /** "subject": history, biology… — cards are question/answer, no dictionary look-ups */
  kind?: "subject";
  /** a copy of a room's shared deck: which one, and the revision it was last updated to */
  source?: { room: string; deck: string; rev: number };
  /** day of the exam, "2026-12-20": the topic is studied so that it is ready by then */
  exam?: string;
  /** folder the topic is shown in, e.g. "Английский"; topics with the same name are together */
  group?: string;
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
  deleted?: boolean;
}

/** A material kept in a topic (a lecture, a chapter). Its text lives in the parts. */
export interface Doc {
  id: string;
  deckId: string;
  name: string;
  /** length of the whole text */
  chars: number;
  parts: number;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

/** One part of a material: as much text as the AI reads at once. The text never changes. */
export interface DocPart {
  /** "<doc id>:<number>" */
  id: string;
  docId: string;
  /** number of the part, from 0 */
  i: number;
  /** paragraphs, one per line */
  text: string;
  summary?: Summary;
  updatedAt: number;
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
  /** FSRS memory model (set once a card is answered with FSRS) */
  stability?: number;
  difficulty?: number;
  lastReview?: number;
}

export type Algorithm = "fsrs" | "sm2";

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
  /** pronunciation recording: a dictionary URL or "media:<sha256>" for a stored file */
  audioUrl?: string;
  /** picture, "media:<sha256>" (e.g. from an Anki deck) */
  image?: string;
  /** wrong answers for a multiple-choice test, one per line (e.g. from an imported test) */
  wrong?: string;
  /** simple sentences with the word, one per line: "sentence | translation"; "" = removed by the user */
  usage?: string;
  /** the paragraph of a material the card was made from: "<doc id>:<part>:<paragraph>" */
  src?: string;
  /** when the card was last answered wrong in a test; 0 after a right answer */
  missAt?: number;
  /** where the card came from, e.g. "anki:<note guid>" — used to skip duplicates on a repeated import */
  origin?: string;
  /** when the card was last looked up in dictionaries (even if nothing was found) */
  enrichedAt?: number;
  fieldSource: Partial<Record<SourcedField, FieldSource>>;
  /** fields edited by hand: automatic enrichment never overwrites them */
  locked: OptionalField[];
  /** fields still empty, waiting for enrichment */
  missing: OptionalField[];
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
  /** a lesson of a course (exam tickets): explanation, worked example, a task to practise on; never edited */
  lesson?: Lesson;
  /** when each part of the card last changed — lets two devices edit different parts without conflict */
  ft?: Partial<Record<CardGroup, number>>;
}

/** Text fields of a card; each one keeps its own change time, so edits from different devices combine. */
export const CONTENT_FIELDS = ["word", "translation", "ipa", "pos", "example", "note", "falseFriend", "level", "audioUrl", "image", "enrichedAt", "wrong", "usage", "src", "missAt"] as const;
export type ContentField = (typeof CONTENT_FIELDS)[number];
/** Change-time keys: each content field, srs = learning progress, deck, del = deleted flag; "content" is the pre-per-field fallback */
export type CardGroup = ContentField | "content" | "srs" | "deck" | "del";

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
  /** look up missing transcriptions, examples etc. in dictionaries when the server is reachable */
  autoEnrich: boolean;
  /** language translations are made into */
  nativeLang: string;
  /** scheduling algorithm */
  algorithm: Algorithm;
  /** when a typed answer doesn't match letter by letter, ask the server's AI whether it is right in meaning */
  meaningCheck: boolean;
  /** cards in one study session: 0 = today's plan, -1 = all that are left, otherwise the number */
  sessionSize: number;
  /** synonyms (same meaning of the translation) come one after another */
  synonyms: boolean;
  /** study cards in a mixed order */
  shuffle: boolean;
  /** language of course cards and lessons */
  courseLang: CourseLang;
}

export const DEFAULT_PREFS: Prefs = {
  dailyNew: 10,
  reverse: false,
  autoAudio: false,
  haptics: true,
  speechLang: "en-US",
  autoEnrich: true,
  nativeLang: "ru",
  algorithm: "fsrs",
  meaningCheck: true,
  sessionSize: 0,
  shuffle: false,
  synonyms: true,
  courseLang: "en",
};
