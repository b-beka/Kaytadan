/**
 * Ready-made tests (questions with answer options) from text or a table.
 * Formats seen in schools and universities:
 *  - "<question> … <variant> …" — the first variant is the right one;
 *  - numbered questions with lettered options "1. … A) … B) …", the right one marked with * or +,
 *    or given by an "Ответ: B" line, or by an answer key at the end ("1-B, 2-C");
 *  - options as "+ right" / "- wrong" lines.
 */

export interface TestItem {
  q: string;
  /** the right answer */
  a: string;
  wrong: string[];
}
export interface ParsedTest {
  items: TestItem[];
  /** questions found but left out: no options, no marked answer, or several marked */
  skipped: number;
}

/** at most this many wrong options are kept per question */
const MAX_WRONG = 7;

const one = (s: string) => s.replace(/\s+/g, " ").trim();
const key = (s: string) => one(s).toLowerCase().replace(/ё/g, "е").replace(/[.;,]+$/, "");

/** Wrong options stored on a card, one per line. */
export const wrongList = (s?: string): string[] => (s ?? "").split("\n").map(one).filter(Boolean);

/** A topic made of test questions: nearly every answered card brings its own wrong options. Such a topic is learned by testing. */
export function isTestTopic(cards: readonly { translation?: string; wrong?: string; deleted?: boolean }[]): boolean {
  const live = cards.filter((c) => !c.deleted && c.translation?.trim());
  return live.length >= 2 && live.filter((c) => wrongList(c.wrong).length > 0).length >= live.length * 0.8;
}

function item(q: string, a: string, wrong: string[]): TestItem | null {
  q = one(q);
  a = one(a).replace(/[;,]$/, "");
  if (!q || !a) return null;
  const seen = new Set([key(a)]);
  const w: string[] = [];
  for (const x of wrong) {
    const t = one(x).replace(/[;,]$/, "");
    if (!t || seen.has(key(t))) continue;
    seen.add(key(t));
    w.push(t);
  }
  return w.length ? { q, a, wrong: w.slice(0, MAX_WRONG) } : null;
}

/* ---------- <question> / <variant> ---------- */
function tagged(text: string): ParsedTest {
  const items: TestItem[] = [];
  let skipped = 0;
  for (const chunk of text.split(/<question\d*>/i).slice(1)) {
    const [q, ...variants] = chunk.split(/<variant\w*>/i).map(one);
    const opts = variants.filter(Boolean);
    const it = opts.length >= 2 ? item(q, opts[0], opts.slice(1)) : null;
    if (it) items.push(it);
    else skipped++;
  }
  return { items, skipped };
}

/* ---------- numbered questions ---------- */
// Cyrillic letters that look like Latin ones, so "Ответ: В" finds option "B)"
const LOOKALIKE: Record<string, string> = { а: "a", в: "b", с: "c", е: "e", о: "o", р: "p", х: "x", к: "k", м: "m", н: "h", т: "t" };
const label = (l: string) => l.toLowerCase();
const latin = (l: string) => LOOKALIKE[label(l)] ?? label(l);

interface Draft { n: number | null; q: string; opts: { label: string | null; text: string; mark: boolean }[]; answer: string | null }

const QUESTION = /^(?:(?:вопрос|question|сұрақ|задание)\s*)?(\d{1,4})\s*[.)]\s*(\S.*)$/i;
const QUESTION_WORD = /^(?:вопрос|question|сұрақ|задание)\s*(\d{1,4})?\s*[.:)]?\s*(\S.*)$/i;
const OPTION = /^([*+]\s*)?([A-Za-zА-Яа-яЁёӘәІіҢңҒғҮүҰұҚқӨөҺһ])\s*[).]\s*(\S.*?)\s*([*+])?$/;
const PLUS_MINUS = /^([+\-–•])\s+(\S.*)$/;
const ANSWER = /^(?:правильный\s+ответ|верный\s+ответ|ответ|answer|correct(?:\s+answer)?|дұрыс\s+жауап|жауабы?)\s*[:\-–]\s*(\S.*)$/i;
/** a heading before an answer key: ends the last question */
const KEY_HEADING = /^(?:ключ(?:и)?|ключ ответов|ответы|правильные ответы|answers?|answer key|жауаптар)\s*(?:к тесту)?\s*:?$/i;
const KEY_PAIR = /(\d{1,4})\s*[-–:.)]\s*([A-Za-zА-Яа-яЁё])(?![\p{L}\p{N}])/gu;

function numbered(text: string): ParsedTest {
  const drafts: Draft[] = [];
  let cur: Draft | null = null;
  const keys = new Map<number, string>();
  const isKeyLine = (line: string) => {
    const pairs = [...line.matchAll(KEY_PAIR)];
    if (!pairs.length) return false;
    // the whole line is pairs like "1-B, 2-C" (and every number is a question we've already seen)
    if (line.replace(KEY_PAIR, "").replace(/[\s,;|]/g, "") !== "") return false;
    if (!pairs.every((p) => drafts.some((d) => d.n === Number(p[1])))) return false;
    for (const p of pairs) keys.set(Number(p[1]), p[2]);
    return true;
  };

  for (const raw of text.split("\n")) {
    const line = one(raw);
    if (!line) continue;
    const ans = ANSWER.exec(line);
    if (ans && cur) {
      cur.answer = ans[1];
      continue;
    }
    if (isKeyLine(line)) continue;
    if (KEY_HEADING.test(line)) {
      cur = null;
      continue;
    }
    const opt = OPTION.exec(line);
    // a lettered line is an option once a question has started — unless it looks like a new question
    if (opt && cur && !QUESTION.test(line)) {
      cur.opts.push({ label: opt[2], text: opt[3], mark: !!opt[1] || !!opt[4] });
      continue;
    }
    const pm = PLUS_MINUS.exec(line);
    if (pm && cur) {
      cur.opts.push({ label: null, text: pm[2], mark: pm[1] === "+" });
      continue;
    }
    const qm = QUESTION.exec(line) ?? QUESTION_WORD.exec(line);
    if (qm) {
      cur = { n: qm[1] ? Number(qm[1]) : null, q: qm[2], opts: [], answer: null };
      drafts.push(cur);
      continue;
    }
    // a line without a marker continues the question or the last option
    if (cur) {
      if (cur.opts.length) cur.opts[cur.opts.length - 1].text += " " + line;
      else cur.q += " " + line;
    }
  }

  const items: TestItem[] = [];
  let skipped = 0;
  for (const d of drafts) {
    const opts = d.opts.map((o) => ({ ...o, text: o.text.replace(/\s*[*+]$/, "") }));
    let right = opts.filter((o) => o.mark);
    const given = d.answer ?? (d.n !== null ? keys.get(d.n) : undefined);
    if (!right.length && given) {
      const g = one(given).replace(/[.)]$/, "");
      right = opts.filter((o) => o.label && label(o.label) === label(g));
      if (!right.length) right = opts.filter((o) => o.label && latin(o.label) === latin(g));
      if (!right.length) right = opts.filter((o) => key(o.text) === key(g));
    }
    const it = opts.length >= 2 && right.length === 1 ? item(d.q, right[0].text, opts.filter((o) => o !== right[0]).map((o) => o.text)) : null;
    if (it) items.push(it);
    else skipped++;
  }
  return { items, skipped };
}

/** Questions with options from pasted text or a document. */
export function parseTest(text: string): ParsedTest {
  const t = text.replace(/\r\n?/g, "\n").replace(/[   ]/g, " ");
  return /<question\d*>/i.test(t) ? tagged(t) : numbered(t);
}

/** A table: question, right answer, then wrong answers in the next columns. A header row is skipped. */
export function rowsToTest(rows: string[][]): ParsedTest {
  const body = rows.length && /вопрос|question|сұрақ/i.test(rows[0][0] ?? "") ? rows.slice(1) : rows;
  const items: TestItem[] = [];
  let skipped = 0;
  for (const r of body) {
    if (!r.some((c) => c?.trim())) continue;
    const it = item(r[0] ?? "", r[1] ?? "", r.slice(2));
    if (it) items.push(it);
    else skipped++;
  }
  return { items, skipped };
}
