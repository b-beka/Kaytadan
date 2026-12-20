/** Checking typed answers and picking wrong options for tests. Pure functions, shared by the app and tests. */

export type Verdict = "right" | "close" | "wrong";

/** Case, "ё", apostrophes, punctuation, brackets and extra spaces do not matter when comparing answers. */
export function normalizeAnswer(s: string): string {
  return s
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\([^)]*\)/g, " ")
    .replace(/['’ʼ‘`´]/g, "") // "I'm" = "Im", "don't" = "dont"
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "") // invisible characters pasted along with text
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Every accepted spelling: the whole answer and each variant listed with "," ";" "/" or "или". */
export function answerVariants(expected: string): string[] {
  const parts = [expected, ...expected.split(/[,;/]|\sили\s|\sor\s/i)];
  const out = new Set<string>();
  for (const p of parts) {
    const n = normalizeAnswer(p);
    if (!n) continue;
    out.add(n);
    if (n.startsWith("to ")) out.add(n.slice(3)); // "to cope with" → "cope with"
  }
  return [...out];
}

/** Edit distance (insert, delete, replace one letter), stopping early once it passes `max`. */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Typos forgiven: none in numbers and dates or very short words, one in short words, two in long ones. */
const typosAllowed = (v: string) => (/\d/.test(v) || v.length <= 3 ? 0 : v.length <= 7 ? 1 : 2);

/** Cyrillic letters that look like Latin ones: a word typed with the layout switched for one letter ("fanсy") still counts. */
const LOOKALIKE: Record<string, string> = { а: "a", в: "b", е: "e", і: "i", ј: "j", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", һ: "h", ѕ: "s" };
const fold = (s: string) => s.replace(/[авеіјкмнорстухһѕ]/g, (ch) => LOOKALIKE[ch]);

export function checkAnswer(given: string, expected: string): Verdict {
  const g = fold(normalizeAnswer(given));
  if (!g) return "wrong";
  const vs = answerVariants(expected).map(fold);
  if (vs.includes(g)) return "right";
  return vs.some((v) => typosAllowed(v) > 0 && editDistance(g, v, typosAllowed(v)) <= typosAllowed(v)) ? "close" : "wrong";
}

export function shuffle<T>(items: readonly T[], rnd: () => number = Math.random): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Wrong options for a multiple-choice question, taken from the other answers of the deck.
 * Answers of the same kind (a year for a year) and similar length come first, so the right one does not stand out.
 */
export function pickDistractors(correct: string, pool: readonly string[], n = 3, rnd: () => number = Math.random): string[] {
  const key = normalizeAnswer(correct);
  const digits = /\d/.test(correct);
  const seen = new Set([key]);
  const cands: string[] = [];
  for (const p of pool) {
    const k = normalizeAnswer(p);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    cands.push(p.trim());
  }
  const score = (s: string) => (/\d/.test(s) === digits ? 0 : 1000) + Math.abs(s.length - correct.length);
  const near = shuffle(cands, rnd).sort((a, b) => score(a) - score(b)).slice(0, Math.max(n * 2, 6));
  return shuffle(near, rnd).slice(0, n);
}
