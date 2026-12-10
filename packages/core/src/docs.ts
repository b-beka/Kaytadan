// Materials kept inside a topic: the text is cut into paragraphs, paragraphs into parts the AI reads one at a time.
// Cutting gives the same result every time, so a card can point at "part 2, paragraph 5" of a material.

/** The AI reads at most this much at once (the server's limit), so a book is studied part by part. */
export const PART_CHARS = 12_000;
/** A very long book keeps its first parts only (about 400 pages). */
export const MAX_PARTS = 100;
const LONG_PARAGRAPH = 900;
const NICE_PARAGRAPH = 600;

const ENDS = /[.!?…:;»")]$/;
const STARTS_LOW = /^[\p{Ll}(,]/u;

/** Breaks a wall of text after sentences, into pieces that are easy to read and to point at. */
function cutLong(p: string): string[] {
  if (p.length <= LONG_PARAGRAPH) return [p];
  const out: string[] = [];
  let cur = "";
  for (let s of p.match(/[^.!?…]+(?:[.!?…]+["»)]*\s*|$)/g) ?? [p]) {
    while (s.length > LONG_PARAGRAPH) {
      // no full stop for a whole page: cut at a space
      const at = s.lastIndexOf(" ", LONG_PARAGRAPH) > 0 ? s.lastIndexOf(" ", LONG_PARAGRAPH) : LONG_PARAGRAPH;
      if (cur) out.push(cur.trim());
      cur = "";
      out.push(s.slice(0, at).trim());
      s = s.slice(at);
    }
    if (cur && cur.length + s.length > NICE_PARAGRAPH) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Paragraphs of a text. PDF files give one line of the page per line, so lines that continue
 * a sentence are joined back; an empty line always starts a new paragraph.
 */
export function paragraphs(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim());
  const lengths = lines.map((l) => l.length).filter((n) => n > 20).sort((a, b) => a - b);
  // the usual width of a page line; lines about this long were broken by the page, not by the author
  const width = lengths[Math.floor(lengths.length * 0.75)] ?? 0;
  const paged = lengths.length >= 4 && width < 140;
  const out: string[] = [];
  let cur = "", last = "";
  for (const l of lines) {
    const goesOn = !!cur && !!l && !ENDS.test(last) && (STARTS_LOW.test(l) || (paged && last.length >= width * 0.75));
    if (goesOn) {
      // "фото-" + "синтез" is one word cut by the page
      cur = /\p{L}-$/u.test(cur) && STARTS_LOW.test(l) ? cur.slice(0, -1) + l : `${cur} ${l}`;
    } else {
      if (cur) out.push(cur);
      cur = l;
    }
    last = l;
  }
  if (cur) out.push(cur);
  return out.flatMap(cutLong);
}

/** The parts of a material; inside a part paragraphs are separated by line breaks. */
export function splitDoc(text: string): string[] {
  const parts: string[] = [];
  let cur = "";
  for (const p of paragraphs(text)) {
    if (cur && cur.length + 1 + p.length > PART_CHARS) {
      parts.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n${p}` : p;
  }
  if (cur) parts.push(cur);
  return parts;
}

/** A line without a full stop that is too short for a paragraph. */
export const isHeading = (p: string): boolean => p.length <= 80 && !/[.!?…;,]$/.test(p);

/* ---------- Where a card comes from ---------- */

export interface SourceRef { doc: string; part: number; par: number }
export const sourceRef = (s: SourceRef): string => `${s.doc}:${s.part}:${s.par}`;
export function parseSource(v: string | undefined): SourceRef | undefined {
  const m = /^([\w-]{1,64}):(\d{1,4}):(\d{1,5})$/.exec(v ?? "");
  return m ? { doc: m[1], part: Number(m[2]), par: Number(m[3]) } : undefined;
}

const plain = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Word beginnings: "клетка" and "клетки" count as the same word. */
const stems = (s: string) => [...new Set(plain(s).split(" ").filter((w) => w.length > 2 || /\d/.test(w)).map((w) => w.slice(0, 5)))];
const share = (need: string[], have: Set<string>) => (need.length ? need.filter((w) => have.has(w)).length / need.length : 0);

export interface SourceHints {
  /** words the AI says it copied from the text */
  quote?: string;
  word: string;
  translation?: string;
  example?: string;
}

/** The paragraph a card was made from, or -1 when nothing in the text is close enough. */
export function locate(pars: readonly string[], h: SourceHints): number {
  const quote = plain(h.quote ?? "");
  if (quote.length >= 12) {
    const i = pars.findIndex((p) => plain(p).includes(quote));
    if (i >= 0) return i;
  }
  const q = stems(h.quote ?? ""), w = stems(h.word), rest = stems(`${h.translation ?? ""} ${h.example ?? ""}`);
  let best = -1, top = 0;
  pars.forEach((p, i) => {
    const have = new Set(stems(p));
    const sq = share(q, have), sw = share(w, have), sr = share(rest, have);
    const sure = (q.length >= 3 && sq >= 0.7) || (w.length > 0 && sw === 1) || (w.length >= 3 && sw >= 0.6) || (rest.length >= 3 && sr >= 0.6);
    // a heading has the term in it too, but the explanation is what the learner needs
    const score = sq * 2 + sw + sr - (isHeading(p) ? 0.6 : 0);
    if (sure && score > top) {
      best = i;
      top = score;
    }
  });
  return best;
}

/** Sentences of a paragraph, to mark the one that answers the card. */
export const sentences = (p: string): string[] => p.match(/[^.!?…]+(?:[.!?…]+["»)]*\s*|$)/g) ?? [p];

/* ---------- Summary ---------- */

export interface Summary { about: string; sections: { title: string; points: string[] }[] }
export function isSummary(v: unknown): v is Summary {
  const s = v as Summary;
  return !!s && typeof s === "object" && typeof s.about === "string" && Array.isArray(s.sections) &&
    s.sections.every((x) => !!x && typeof x.title === "string" && Array.isArray(x.points) && x.points.every((p) => typeof p === "string"));
}
