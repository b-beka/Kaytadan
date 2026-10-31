import { useState } from "react";
import { defaultRoles, dropHeader, parseLines, rowsToWords, type ColumnRole, type Deck } from "@kaytadan/core";
import { db, makeCard, uid } from "../lib/db";
import { plural, useUi } from "../lib/ui";
import { clip, LIMITS, stamp } from "../lib/clock";
import { Sheet } from "./Sheet";
import { LANGS } from "./DeckSheet";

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

  const rows = dropHeader(mode === "file" ? (fileRows ?? []) : parseLines(text));
  const cols = Math.max(2, ...rows.map((r) => r.length));
  const roles = defaultRoles(cols).map((r, i) => roleOverride[i] ?? r);
  const words = rowsToWords(rows, roles);

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    setFileName(f.name);
    setRoleOverride({});
    if (!newName) setNewName(f.name.replace(/\.[^.]+$/, ""));
    try {
      if (/\.(xlsx|xls|ods)$/i.test(f.name)) {
        const XLSX = await import("xlsx");
        const wb = XLSX.read(await f.arrayBuffer());
        const ws = wb.Sheets[wb.SheetNames[0]];
        const data = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, blankrows: false });
        setFileRows(data.map((r) => r.map((v) => String(v ?? "").trim())).filter((r) => r[0]));
      } else {
        setFileRows(parseLines(await f.text()));
      }
    } catch {
      setFileRows([]);
      toast("Не удалось прочитать файл");
    }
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
          onDrop={(e) => { e.preventDefault(); setOver(false); readFile(e.dataTransfer.files[0]); }}
        >
          <b>{fileName || "Выберите или перетащите файл"}</b>
          Excel (.xlsx), CSV, TSV или TXT · из Google Таблиц: «Скачать → CSV»
          <input type="file" hidden accept=".xlsx,.xls,.ods,.csv,.tsv,.txt,text/plain,text/csv" onChange={(e) => readFile(e.target.files?.[0])} />
        </label>
      )}
      {mode === "anki" && (
        <div className="drop" style={{ cursor: "default" }}>
          <b>Колоды Anki (.apkg)</b>
          Слова, картинки, аудио и прогресс повторений. Появится в одном из следующих этапов — пока экспортируйте колоду из Anki как «Notes in Plain Text» и вставьте файл во вкладке «Файл».
        </div>
      )}

      {mode !== "anki" && rows.length > 0 && (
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
