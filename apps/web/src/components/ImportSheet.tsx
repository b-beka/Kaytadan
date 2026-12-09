import { useState } from "react";
import { defaultRoles, dropHeader, parseLines, rowsToWords, type ColumnRole, type Deck } from "@kaytadan/core";
import { db, makeCard, uid } from "../lib/db";
import { plural, useUi } from "../lib/ui";
import { clip, LIMITS, stamp } from "../lib/clock";
import { Sheet } from "./Sheet";
import { LANGS } from "./DeckSheet";
import { AnkiImport } from "./AnkiImport";

interface Props {
  open: boolean;
  decks: Deck[];
  onClose: () => void;
  onDone: (deckId: string) => void;
}

export function ImportSheet({ open, decks, onClose, onDone }: Props) {
  return (
    <Sheet open={open} title="Импорт слов" onClose={onClose}>
      <ImportForm decks={decks} onClose={onClose} onDone={onDone} />
    </Sheet>
  );
}

const TABLE_FILE = /\.(xlsx|xls|ods|csv|tsv|txt)$/i;
const ACCEPT = ".xlsx,.xls,.ods,.csv,.tsv,.txt,text/plain,text/csv";

/** Rows of a word table: Excel through the xlsx reader, everything else as text. */
async function readRows(f: File): Promise<string[][]> {
  if (/\.(xlsx|xls|ods)$/i.test(f.name)) {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(await f.arrayBuffer());
    const ws = wb.Sheets[wb.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, blankrows: false });
    return data.map((r) => r.map((v) => String(v ?? "").trim())).filter((r) => r[0]);
  }
  return parseLines(await f.text());
}

/** Files dropped onto the page, including everything inside dropped folders. */
async function droppedFiles(dt: DataTransfer): Promise<File[]> {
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

interface BatchFile { name: string; words: ReturnType<typeof rowsToWords> }
const deckNameOf = (file: string) => file.replace(/\.[^.]+$/, "").trim();

const SAMPLE = "apple — яблоко\nto borrow; занимать\nserendipity\tсчастливая случайность\nbeautiful - красивый";
const ROLE_NAMES: [ColumnRole, string][] = [["word", "Слово"], ["translation", "Перевод"], ["example", "Пример"], ["skip", "Пропустить"]];

function ImportForm({ decks, onClose, onDone }: Omit<Props, "open">) {
  const { toast } = useUi();
  const [mode, setMode] = useState<"paste" | "file" | "anki">("paste");
  const [text, setText] = useState("");
  const [fileRows, setFileRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState("");
  const [roleOverride, setRoleOverride] = useState<Record<number, ColumnRole>>({});
  const [target, setTarget] = useState<string>("new");
  const [newName, setNewName] = useState("");
  const [lang, setLang] = useState("en-US");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState<BatchFile[] | null>(null);
  const [batchOne, setBatchOne] = useState(false);
  const [skipped, setSkipped] = useState(0);

  const rows = dropHeader(mode === "file" ? (fileRows ?? []) : parseLines(text));
  const cols = Math.max(2, ...rows.map((r) => r.length));
  const roles = defaultRoles(cols).map((r, i) => roleOverride[i] ?? r);
  const words = rowsToWords(rows, roles);

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    setBatch(null);
    setFileName(f.name);
    setRoleOverride({});
    if (!newName) setNewName(deckNameOf(f.name));
    try {
      setFileRows(await readRows(f));
    } catch {
      setFileRows([]);
      toast("Не удалось прочитать файл");
    }
  };

  // several files or a whole folder: each file becomes its own deck (or all go into one)
  const readFiles = async (list: File[]) => {
    const files = list.filter((f) => TABLE_FILE.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
    setSkipped(list.length - files.length);
    if (files.length === 0) return toast("Нет подходящих файлов: нужны Excel, CSV, TSV или TXT");
    if (files.length === 1) return readFile(files[0]);
    setBusy(true);
    const out: BatchFile[] = [];
    for (const f of files) {
      try {
        const rows = dropHeader(await readRows(f));
        const cols = Math.max(2, ...rows.map((r) => r.length));
        out.push({ name: f.name, words: rowsToWords(rows, defaultRoles(cols)) });
      } catch {
        out.push({ name: f.name, words: [] });
      }
    }
    setBusy(false);
    setFileRows(null);
    setFileName("");
    setBatch(out);
  };

  const batchWords = (batch ?? []).reduce((n, f) => n + f.words.length, 0);
  const batchDecks = (batch ?? []).filter((f) => f.words.length).length;

  const runBatch = async () => {
    if (!batch || !batchWords) return toast("В файлах нет строк для импорта");
    setBusy(true);
    const now = stamp();
    const safe = (w: BatchFile["words"][number]) => ({ word: clip(w.word, LIMITS.word)!, translation: clip(w.translation, LIMITS.text), example: clip(w.example, LIMITS.text) });
    let firstDeck = "";
    await db.transaction("rw", db.decks, db.cards, async () => {
      let oneDeck = batchOne ? target : "";
      if (batchOne && target === "new") {
        oneDeck = uid();
        await db.decks.add({ id: oneDeck, name: clip(newName.trim(), LIMITS.deckName) || `Импорт · ${new Date().toLocaleDateString("ru-RU")}`, lang, createdAt: now, updatedAt: now });
      }
      let t = now;
      for (const f of batch) {
        if (!f.words.length) continue;
        let deckId = oneDeck;
        if (!deckId) {
          deckId = uid();
          await db.decks.add({ id: deckId, name: clip(deckNameOf(f.name), LIMITS.deckName) || "Импорт", lang, createdAt: t, updatedAt: t });
        }
        firstDeck ||= deckId;
        await db.cards.bulkAdd(f.words.map((w, i) => makeCard(deckId, safe(w), t + i)));
        t += f.words.length + 1;
      }
    });
    setBusy(false);
    toast(
      batchOne
        ? `Импортировано ${batchWords} ${plural(batchWords, "слово", "слова", "слов")}`
        : `Импортировано ${batchWords} ${plural(batchWords, "слово", "слова", "слов")} в ${batchDecks} ${plural(batchDecks, "колоду", "колоды", "колод")}`,
    );
    onDone(firstDeck);
    onClose();
  };

  const run = async () => {
    if (!words.length) return toast(roles.includes("word") ? "Нет строк для импорта" : "Выберите колонку со словом");
    setBusy(true);
    const now = stamp();
    let deckId = target;
    if (target === "new") {
      deckId = uid();
      await db.decks.add({ id: deckId, name: clip(newName.trim(), LIMITS.deckName) || `Импорт · ${new Date().toLocaleDateString("ru-RU")}`, lang, createdAt: now, updatedAt: now });
    }
    // long cells are shortened so every card stays within the sync size limit
    const safe = words.map((w) => ({ word: clip(w.word, LIMITS.word)!, translation: clip(w.translation, LIMITS.text), example: clip(w.example, LIMITS.text) }));
    await db.cards.bulkAdd(safe.map((w, i) => makeCard(deckId, w, now + i)));
    setBusy(false);
    toast(`Импортировано ${words.length} ${plural(words.length, "слово", "слова", "слов")}`);
    onDone(deckId);
    onClose();
  };

  return (
    <>
      <div className="seg" role="group" aria-label="Источник">
        {([["paste", "Вставить"], ["file", "Файл"], ["anki", "Anki"]] as const).map(([m, n]) => (
          <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{n}</button>
        ))}
      </div>

      {mode === "paste" && (
        <div className="field">
          <label htmlFor="imp-text">Строки «слово — перевод»: тире, табуляция, точка с запятой или запятая</label>
          <textarea id="imp-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={SAMPLE} spellCheck={false} />
          {!text && <button className="link-btn" style={{ justifySelf: "start" }} onClick={() => setText(SAMPLE)}>Вставить пример</button>}
        </div>
      )}
      {mode === "file" && (
        <label
          className={`drop ${over ? "over" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={async (e) => { e.preventDefault(); setOver(false); readFiles(await droppedFiles(e.dataTransfer)); }}
        >
          <b>{fileName || (batch ? `Выбрано файлов: ${batch.length}` : "Выберите или перетащите файлы")}</b>
          Excel (.xlsx), CSV, TSV или TXT · можно несколько файлов или целую папку
          <input type="file" hidden multiple accept={ACCEPT} onChange={(e) => { readFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
        </label>
      )}
      {mode === "file" && (
        <label className="link-btn folder-btn">
          Выбрать папку
          <input
            type="file"
            hidden
            ref={(el) => el?.setAttribute("webkitdirectory", "")}
            onChange={(e) => { readFiles([...(e.target.files ?? [])]); e.target.value = ""; }}
          />
        </label>
      )}
      {mode === "file" && batch && (
        <>
          <div>
            <div className="label" style={{ marginBottom: 6 }}>
              {batch.length} {plural(batch.length, "файл", "файла", "файлов")} · {batchWords} {plural(batchWords, "слово", "слова", "слов")}
              {skipped > 0 && ` · пропущено других файлов: ${skipped}`}
            </div>
            <div className="list doc-cards">
              {batch.map((f) => (
                <div className="item batch-item" key={f.name}>
                  <b>{deckNameOf(f.name)}</b>
                  <span className="num">{f.words.length ? `${f.words.length} ${plural(f.words.length, "слово", "слова", "слов")}` : "не прочитался"}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="seg" role="group" aria-label="Как добавить" style={{ ["--n" as string]: 2 }}>
            <button aria-pressed={!batchOne} onClick={() => setBatchOne(false)}>Колода на каждый файл</button>
            <button aria-pressed={batchOne} onClick={() => setBatchOne(true)}>Всё в одну колоду</button>
          </div>
          {batchOne && (
            <div className="field">
              <label htmlFor="imp-target">Куда добавить</label>
              <select id="imp-target" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="new">Новая колода</option>
                {decks.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </div>
          )}
          <div className="field-row">
            {batchOne && target === "new" && (
              <div className="field">
                <label htmlFor="imp-name">Название</label>
                <input id="imp-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Импорт" />
              </div>
            )}
            {(!batchOne || target === "new") && (
              <div className="field">
                <label htmlFor="imp-lang">Язык слов</label>
                <select id="imp-lang" value={lang} onChange={(e) => setLang(e.target.value)}>
                  {LANGS.map(([v, n]) => (
                    <option key={v} value={v}>{n}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <button className="btn primary" style={{ minHeight: 50 }} onClick={runBatch} disabled={busy || !batchWords}>
            {batchOne
              ? `Импортировать ${batchWords} ${plural(batchWords, "слово", "слова", "слов")}`
              : `Создать ${batchDecks} ${plural(batchDecks, "колоду", "колоды", "колод")} · ${batchWords} ${plural(batchWords, "слово", "слова", "слов")}`}
          </button>
        </>
      )}
      {mode === "anki" && (
        <AnkiImport
          onDone={(deckId) => {
            onDone(deckId);
            onClose();
          }}
        />
      )}

      {mode !== "anki" && !(mode === "file" && batch) && rows.length > 0 && (
        <>
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Предпросмотр · {rows.length} {plural(rows.length, "строка", "строки", "строк")}</div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {roles.map((r, i) => (
                      <th key={i}>
                        <select value={r} aria-label={`Колонка ${i + 1}`} onChange={(e) => setRoleOverride((o) => ({ ...o, [i]: e.target.value as ColumnRole }))}>
                          {ROLE_NAMES.map(([v, n]) => (
                            <option key={v} value={v}>{n}</option>
                          ))}
                        </select>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 6).map((r, ri) => (
                    <tr key={ri}>
                      {roles.map((_, i) => (
                        <td key={i}>{r[i] ?? ""}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="field">
            <label htmlFor="imp-target">Куда добавить</label>
            <select id="imp-target" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="new">Новая колода</option>
              {decks.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>
          {target === "new" && (
            <div className="field-row">
              <div className="field">
                <label htmlFor="imp-name">Название</label>
                <input id="imp-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Импорт" />
              </div>
              <div className="field">
                <label htmlFor="imp-lang">Язык слов</label>
                <select id="imp-lang" value={lang} onChange={(e) => setLang(e.target.value)}>
                  {LANGS.map(([v, n]) => (
                    <option key={v} value={v}>{n}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <button className="btn primary" style={{ minHeight: 50 }} onClick={run} disabled={busy}>
            Импортировать {words.length} {plural(words.length, "слово", "слова", "слов")}
          </button>
        </>
      )}
    </>
  );
}
