import { defaultRoles, detectMaterial, detectTable, dropHeader, rowsToWords, type ImportedWord, type MaterialKind } from "@kaytadan/core";
import { readDocText } from "./docText";
import { readRows } from "./tableRows";

/** What the user brought, read and roughly recognised. */
export type Material =
  | { type: "text"; name: string; text: string; kind: MaterialKind }
  | { type: "table"; name: string; rows: string[][]; kind: MaterialKind }
  | { type: "batch"; files: BatchFile[]; skipped: number }
  | { type: "anki"; file: File };

export interface BatchFile { name: string; words: ImportedWord[] }

export const MATERIAL_ACCEPT = ".pdf,.docx,.txt,.md,.xlsx,.xls,.ods,.csv,.tsv,.apkg,.colpkg,application/pdf,text/plain,text/csv";
const ANKI = /\.(apkg|colpkg)$/i;
const DOC = /\.(pdf|docx|txt|md)$/i;
const TABLE = /\.(xlsx|xls|ods|csv|tsv)$/i;

/** File name without its extension: the default name for a new topic. */
export const baseName = (file: string) => file.replace(/\.[^.]+$/, "").trim();

const tableWords = (raw: string[][]): ImportedWord[] => {
  const rows = dropHeader(raw);
  return rowsToWords(rows, defaultRoles(Math.max(2, ...rows.map((r) => r.length))));
};

export const fromText = (text: string, name = ""): Material => ({ type: "text", name, text, kind: detectMaterial(text) });

export async function fromFiles(list: File[]): Promise<Material> {
  const anki = list.find((f) => ANKI.test(f.name));
  if (anki) return { type: "anki", file: anki };
  const files = list
    .filter((f) => DOC.test(f.name) || TABLE.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
  if (!files.length) throw new Error("Такой файл приложение не понимает. Подойдут PDF, Word (.docx), TXT, Excel, CSV и колоды Anki");
  const skipped = list.length - files.length;

  if (files.length === 1) {
    const f = files[0], name = baseName(f.name);
    if (TABLE.test(f.name)) {
      const rows = await readRows(f);
      if (!rows.length) throw new Error("В таблице нет строк");
      return { type: "table", name, rows, kind: detectTable(rows) };
    }
    return fromText(await readDocText(f, { lines: true }), name);
  }

  // several texts are one big material; several word lists become a topic each
  if (files.every((f) => DOC.test(f.name))) {
    const texts: string[] = [];
    for (const f of files) texts.push(await readDocText(f, { lines: true }));
    const all = fromText(texts.join("\n"), baseName(files[0].name));
    if (all.type === "text" && all.kind !== "words") return all;
  }
  const batch: BatchFile[] = [];
  for (const f of files) {
    if (/\.(pdf|docx)$/i.test(f.name)) batch.push({ name: f.name, words: [] });
    else batch.push({ name: f.name, words: await readRows(f).then(tableWords, () => []) });
  }
  return { type: "batch", files: batch, skipped };
}

/** Files dropped onto the page, including everything inside dropped folders. */
export async function droppedFiles(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items].map((it) => it.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return [...dt.files];
  const out: File[] = [];
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) {
      out.push(await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)));
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      // readEntries returns the folder in chunks: keep asking until it is empty
      for (;;) {
        const chunk = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!chunk.length) break;
        for (const c of chunk) await walk(c);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}
