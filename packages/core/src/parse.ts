/** Column roles in the import preview. */
export type ColumnRole = "word" | "translation" | "example" | "skip";

/**
 * Splits pasted text into rows. Each line picks its own separator:
 * tab, then semicolon, then a spaced dash (— – -), then comma.
 */
export function parseLines(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      let parts: string[];
      if (line.includes("\t")) parts = line.split("\t");
      else if (line.includes(";")) parts = line.split(";");
      else if (/\s[—–-]\s/.test(line)) parts = line.split(/\s[—–-]\s/);
      else parts = line.split(",");
      return parts.map((p) => p.trim().replace(/^"(.*)"$/, "$1")).filter((p, i) => p || i === 0);
    })
    .filter((r) => r.length && r[0]);
}

/** Default roles: first column is the word, second the translation, third an example. */
export function defaultRoles(columns: number): ColumnRole[] {
  const base: ColumnRole[] = ["word", "translation", "example"];
  return Array.from({ length: columns }, (_, i) => base[i] ?? "skip");
}

const HEADER_WORDS = new Set([
  "word", "words", "term", "front", "back", "translation", "meaning", "definition", "example",
  "слово", "слова", "перевод", "значение", "пример",
  "сөз", "аударма", "мысал",
]);

/** Drops a header row like "word, translation" / "перевод; слово": every non-empty cell is a column name. */
export function dropHeader(rows: string[][]): string[][] {
  const cells = (rows[0] ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean);
  return cells.length && cells.every((c) => HEADER_WORDS.has(c)) ? rows.slice(1) : rows;
}

export interface ImportedWord {
  word: string;
  translation?: string;
  example?: string;
}

export function rowsToWords(rows: string[][], roles: ColumnRole[]): ImportedWord[] {
  const idx = (r: ColumnRole) => roles.indexOf(r);
  const w = idx("word");
  if (w < 0) return [];
  const t = idx("translation");
  const e = idx("example");
  return rows
    .map((r) => ({
      word: (r[w] ?? "").trim(),
      translation: t >= 0 ? r[t]?.trim() || undefined : undefined,
      example: e >= 0 ? r[e]?.trim() || undefined : undefined,
    }))
    .filter((x) => x.word);
}
