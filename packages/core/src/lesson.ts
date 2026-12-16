// Course lessons: a topic made of exam tickets, each with theory questions and a task to practise on.
import type { Card } from "./types.ts";

export type CourseLang = "en" | "ru";
/** The same text in English and in Russian. */
export interface LessonText { en: string; ru: string }
/** One number the learner has to find, e.g. "absolute error". */
export interface LessonField { label: LessonText; answer: number; /** allowed difference */ tol: number }
export interface Lesson {
  /** ticket number: the cards of one ticket are one lesson */
  ticket: number;
  /** place in the ticket, from 1 */
  n: number;
  /** the question and the answer in Russian; the card itself is in English */
  ru: { word: string; translation: string };
  /** what the topic is about, in simple words */
  explain?: LessonText;
  /** a worked example, step by step */
  example?: LessonText;
  /** a similar small task to solve oneself */
  practice?: { task: LessonText; fields: LessonField[]; solution: LessonText };
}

const isText = (v: unknown, max: number): v is LessonText =>
  !!v && typeof v === "object" && typeof (v as LessonText).en === "string" && typeof (v as LessonText).ru === "string" &&
  (v as LessonText).en.length <= max && (v as LessonText).ru.length <= max;

/** Shape check for a lesson that came from another device. */
export function isLesson(v: unknown): v is Lesson {
  if (!v || typeof v !== "object") return false;
  const l = v as Lesson;
  if (!Number.isInteger(l.ticket) || !Number.isInteger(l.n) || !l.ru || typeof l.ru.word !== "string" || typeof l.ru.translation !== "string") return false;
  if (l.explain !== undefined && !isText(l.explain, 4000)) return false;
  if (l.example !== undefined && !isText(l.example, 4000)) return false;
  if (l.practice !== undefined) {
    const p = l.practice;
    if (!isText(p.task, 2000) || !isText(p.solution, 4000) || !Array.isArray(p.fields) || p.fields.length > 8) return false;
    if (!p.fields.every((f) => isText(f.label, 200) && Number.isFinite(f.answer) && Number.isFinite(f.tol))) return false;
  }
  return true;
}

/** Does the card have a Russian version that differs from the card itself? (A course in one language, e.g. Kazakh, has none.) */
export function translated(card: Pick<Card, "word" | "translation"> & { lesson?: Lesson }): boolean {
  const ru = card.lesson?.ru;
  return !!ru && ((!!ru.word && ru.word !== card.word) || (!!ru.translation && ru.translation !== card.translation));
}

/** The card as it is shown in the chosen language: a Russian question and answer instead of the English ones. */
export function inLang<T extends Pick<Card, "word" | "translation"> & { lesson?: Lesson }>(card: T, lang: CourseLang): T {
  if (lang !== "ru" || !card.lesson?.ru || !translated(card)) return card;
  return { ...card, word: card.lesson.ru.word || card.word, translation: card.lesson.ru.translation || card.translation };
}

/** A number typed by the learner: "1,5", "-0.25", "3/4", "≈ 2.09"; null if it isn't one. */
export function parseNumber(s: string): number | null {
  const t = s.replace(/[≈~\s]/g, "").replace(/[−–]/g, "-").replace(",", ".");
  if (!t) return null;
  const frac = /^(-?\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(t);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : null;
  const n = /^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(t) ? Number(t) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Is the typed answer right within the allowed difference (with a little room for rounding)? */
export function checkNumber(given: string, f: Pick<LessonField, "answer" | "tol">): boolean {
  const n = parseNumber(given);
  return n !== null && Math.abs(n - f.answer) <= f.tol * 1.0001 + 1e-12;
}

/** Tickets of a course with their cards in order. */
export function tickets<T extends { lesson?: Lesson; deleted?: boolean }>(cards: T[]): { ticket: number; cards: T[] }[] {
  const by = new Map<number, T[]>();
  for (const c of cards) if (c.lesson && !c.deleted) by.set(c.lesson.ticket, [...(by.get(c.lesson.ticket) ?? []), c]);
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([ticket, list]) => ({ ticket, cards: list.sort((a, b) => a.lesson!.n - b.lesson!.n) }));
}
