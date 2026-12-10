import { parseTest } from "./testimport.ts";

/** What the user brought: a ready-made test, a list of words, or a text to make cards and tests from. */
export type MaterialKind = "test" | "words" | "lecture";

const PAIR = /^(.{1,60}?)(?:\t+|\s+[-–—=]\s+|\s*;\s*)(\S.*)$/;
const COMMA_PAIR = /^([^,.]{1,40}),\s*([^,.]{1,60})$/;

// a long line that ends with a full stop is a sentence of a text, not "word — translation"
const isPair = (l: string) => l.length <= (l.endsWith(".") ? 80 : 160) && (PAIR.test(l) || COMMA_PAIR.test(l));
/** "serendipity", "to look after": a word or a short phrase without a translation */
const isWord = (l: string) => l.length <= 40 && l.split(" ").length <= 3 && !/[.!?:]$/.test(l);

/** Guesses from the text itself; the user can always pick another kind. Line breaks must be kept. */
export function detectMaterial(text: string): MaterialKind {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "lecture";
  const { items } = parseTest(text);
  // a question takes one line and each option one more; a lecture may end with a couple of questions
  const covered = items.reduce((n, it) => n + 2 + it.wrong.length, 0);
  if (items.length && covered / lines.length >= 0.3) return "test";
  const pairs = lines.filter(isPair).length;
  if (pairs / lines.length >= 0.6) return "words";
  if (lines.filter((l) => isPair(l) || isWord(l)).length / lines.length >= 0.9) return "words";
  return "lecture";
}

/** A table is a test when its heading says so, or when most rows are a question with several options. */
export function detectTable(rows: string[][]): MaterialKind {
  if (/вопрос|question|сұрақ/i.test(rows[0]?.[0] ?? "")) return "test";
  const quiz = rows.filter((r) => r.filter((c) => c?.trim()).length >= 4 && (r[0].includes("?") || r[0].trim().split(/\s+/).length > 3));
  return rows.length && quiz.length / rows.length >= 0.6 ? "test" : "words";
}
