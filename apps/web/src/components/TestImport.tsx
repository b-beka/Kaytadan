import { useMemo, useState } from "react";
import { parseTest, rowsToTest, type Deck, type ParsedTest } from "@kaytadan/core";
import { readDocText } from "../lib/docText";
import { saveTestDeck, type SavedQuestion } from "../lib/tests";
import { plural, useUi } from "../lib/ui";
import { readRows } from "../lib/tableRows";

const TEST_ACCEPT = ".pdf,.docx,.txt,.md,.xlsx,.xls,.ods,.csv,.tsv,application/pdf,text/plain,text/csv";
const SAMPLE = `1. Столица Казахстана?
A) Алматы
*B) Астана
C) Шымкент`;

/** A ready-made test from a file or pasted text: questions with their own answer options. */
export function TestImport({ decks, onDone }: { decks: Deck[]; onDone: (deckId: string) => void }) {
  const [text, setText] = useState("");
  const [table, setTable] = useState<ParsedTest | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  const [help, setHelp] = useState(false);

  const parsed = useMemo(() => table ?? (text.trim() ? parseTest(text) : null), [table, text]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    setReading(true);
    try {
      if (/\.(xlsx|xls|ods|csv|tsv)$/i.test(f.name)) {
        setTable(rowsToTest(await readRows(f)));
        setText("");
      } else {
        setTable(null);
        setText(await readDocText(f, { lines: true }));
      }
      setFileName(f.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось прочитать файл");
    } finally {
      setReading(false);
    }
  };

  return (
    <>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); }}
      >
        <b>{reading ? "Читаем файл…" : fileName || "Выберите или перетащите файл с тестом"}</b>
        Word, PDF, TXT или таблица Excel
        <input type="file" hidden accept={TEST_ACCEPT} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      <div className="field">
        <label htmlFor="ti-text">Или вставьте текст теста</label>
        <textarea
          id="ti-text"
          className="plain"
          rows={6}
          value={table ? "" : text}
          onChange={(e) => { setTable(null); setFileName(""); setText(e.target.value); }}
          placeholder={SAMPLE}
          disabled={!!table}
        />
        <button type="button" className="link-btn" style={{ justifySelf: "start" }} onClick={() => setHelp((h) => !h)}>
          {help ? "Скрыть форматы" : "Какие форматы понимает приложение"}
        </button>
        {help && (
          <ul className="note formats">
            <li><code>&lt;question&gt;</code> вопрос, затем <code>&lt;variant&gt;</code> варианты — первый вариант правильный.</li>
            <li>Нумерованные вопросы «1. …» и варианты «A) …» или «а) …». Правильный отмечен <code>*</code> или <code>+</code>, или ниже строка «Ответ: B», или в конце ключ «1-B, 2-C».</li>
            <li>Варианты строками «+ правильный» и «- неверный».</li>
            <li>Таблица: вопрос, правильный ответ, дальше неверные варианты по колонкам.</li>
          </ul>
        )}
      </div>
      {error && <p className="note" role="alert" style={{ color: "var(--again)", margin: 0 }}>{error}</p>}
      {parsed && <TestPreview parsed={parsed} />}
      {parsed && parsed.items.length > 0 && (
        <SaveTestForm
          key={fileName}
          items={parsed.items}
          decks={decks}
          defaultName={fileName.replace(/\.[^.]+$/, "") || "Тест"}
          onSaved={onDone}
        />
      )}
    </>
  );
}

function TestPreview({ parsed }: { parsed: ParsedTest }) {
  const { items, skipped } = parsed;
  if (!items.length)
    return (
      <p className="note" style={{ margin: 0 }}>
        Вопросы с вариантами не найдены. Проверьте, что правильный ответ отмечен — форматы описаны выше.
      </p>
    );
  return (
    <div>
      <div className="label" style={{ marginBottom: 6 }}>
        Найдено {items.length} {plural(items.length, "вопрос", "вопроса", "вопросов")}
        {skipped > 0 && ` · пропущено ${skipped}: нет вариантов или не отмечен ответ`}
      </div>
      <div className="list doc-cards">
        {items.slice(0, 50).map((it, i) => (
          <div className="item" key={i}>
            <b>{it.q}</b>
            <small className="t-right">✓ {it.a}</small>
            <small>{it.wrong.join(" · ")}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Where to keep a test: a new subject deck or one of the user's decks. */
export function SaveTestForm({ items, decks, defaultName, onSaved, onBack }: {
  items: SavedQuestion[]; decks: Deck[]; defaultName: string; onSaved: (deckId: string) => void; onBack?: () => void;
}) {
  const { toast } = useUi();
  const [target, setTarget] = useState("new");
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const live = decks.filter((d) => !d.deleted);

  const save = async () => {
    setBusy(true);
    try {
      const r = await saveTestDeck(items, target, name);
      toast(
        `Добавлено ${r.added} ${plural(r.added, "вопрос", "вопроса", "вопросов")}` + (r.skipped ? `, ${r.skipped} уже были в колоде` : ""),
      );
      onSaved(r.deckId);
    } catch {
      toast("Не удалось сохранить");
      setBusy(false);
    }
  };

  return (
    <>
      <div className="field">
        <label htmlFor="ts-target">Куда сохранить</label>
        <select id="ts-target" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="new">Новая колода</option>
          {live.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>
      {target === "new" && (
        <div className="field">
          <label htmlFor="ts-name">Название</label>
          <input id="ts-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Тест" />
        </div>
      )}
      <p className="note" style={{ margin: 0 }}>
        Каждый вопрос станет карточкой со своими вариантами: в «Тесте по колоде» будут именно они, а на карточках — вопрос и правильный ответ.
      </p>
      <div className="btn-row">
        {onBack && <button className="btn" onClick={onBack} disabled={busy}>Назад</button>}
        <button className="btn primary" onClick={save} disabled={busy}>
          Сохранить {items.length} {plural(items.length, "вопрос", "вопроса", "вопросов")}
        </button>
      </div>
    </>
  );
}
