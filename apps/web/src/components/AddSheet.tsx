import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { splitDoc, type Deck, type Doc, type MaterialKind } from "@kaytadan/core";
import { db } from "../lib/db";
import { droppedFiles, fromFiles, fromText, MATERIAL_ACCEPT, type Material } from "../lib/material";
import { AnkiImport } from "./AnkiImport";
import { BatchForm, WordsForm } from "./WordsForm";
import { DocForm } from "./DocForm";
import { Sheet } from "./Sheet";
import { TestForm } from "./TestForm";

/** make more from one part of a material that is already in a topic */
export interface MoreFrom { doc: Doc; part: number; kind: "cards" | "quiz" }

interface Props {
  open: boolean;
  decks: Deck[];
  /** opened from a topic's page: new cards go there by default */
  topicId?: string;
  from?: MoreFrom;
  /** text shared from another app */
  initialText?: string;
  onClose: () => void;
  onDone: (deckId: string) => void;
  onManual: () => void;
  onLogin: () => void;
}

const KINDS: [MaterialKind, string][] = [["lecture", "Лекция"], ["words", "Слова"], ["test", "Тест"]];
const KIND_NOTE: Record<MaterialKind, string> = {
  lecture: "Текст: ИИ сделает из него карточки, вопросы и конспект.",
  words: "Список «слово — перевод» или «термин — определение».",
  test: "Готовые вопросы с вариантами ответа.",
};

/** The one way to add anything: a file, a text, or a card written by hand. */
export function AddSheet({ open, onClose, from, ...p }: Props) {
  return (
    <Sheet open={open} title={from ? "Ещё из материала" : "Добавить материал"} onClose={onClose}>
      {open && (from ? <MoreForm from={from} {...p} /> : <AddForm {...p} />)}
    </Sheet>
  );
}

const nothing = () => {};
function MoreForm({ from, decks, topicId, onDone, onLogin }: Omit<Props, "open" | "onClose" | "from"> & { from: MoreFrom }) {
  const parts = useLiveQuery(() => db.parts.where("docId").equals(from.doc.id).sortBy("i"), [from.doc.id]);
  if (!parts) return null;
  return (
    <>
      <div className="doc-file"><b>{from.doc.name}</b></div>
      <DocForm
        parts={parts.map((p) => p.text)}
        name={from.doc.name}
        from={{ id: from.doc.id, part: from.part, kind: from.kind }}
        decks={decks}
        topicId={topicId}
        onDone={onDone}
        onLogin={onLogin}
        onMade={nothing}
      />
    </>
  );
}

function AddForm({ decks, topicId, initialText, onDone, onManual, onLogin }: Omit<Props, "open" | "onClose" | "from">) {
  const [material, setMaterial] = useState<Material | null>(null);
  const [text, setText] = useState(initialText ?? "");
  const [over, setOver] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  // the AI has answered: the choice of material is hidden, so a stray tap cannot throw the result away
  const [made, setMade] = useState(false);
  const parts = useMemo(() => (material?.type === "text" ? splitDoc(material.text) : []), [material]);

  const read = async (files: File[]) => {
    if (!files.length) return;
    setError("");
    setReading(true);
    try {
      setMaterial(await fromFiles(files));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось прочитать файл");
    } finally {
      setReading(false);
    }
  };

  if (material) {
    const again = () => setMaterial(null);
    const common = { decks, topicId, onDone };
    const name = material.type === "anki" ? material.file.name
      : material.type === "batch" ? `Файлов: ${material.files.length}`
      : material.name || "Вставленный текст";
    return (
      <>
        {!made && (
          <div className="doc-file">
            <b>{name}</b>
            <button className="link-btn" onClick={again}>Другой</button>
          </div>
        )}
        {material.type === "anki" ? <AnkiImport file={material.file} onDone={onDone} />
          : material.type === "batch" ? <BatchForm {...common} files={material.files} skipped={material.skipped} />
          : (
            <>
              {!made && <div className="field">
                <span className="label">Что это</span>
                <div className="seg" role="group" aria-label="Что это" style={{ ["--n" as string]: material.type === "table" ? 2 : 3 }}>
                  {KINDS.filter(([k]) => material.type === "text" || k !== "lecture").map(([k, n]) => (
                    <button key={k} aria-pressed={material.kind === k} onClick={() => setMaterial({ ...material, kind: k })}>{n}</button>
                  ))}
                </div>
                <small className="note">{KIND_NOTE[material.kind]}</small>
              </div>}
              {material.kind === "words" ? <WordsForm {...common} material={material} />
                : material.kind === "test" ? <TestForm {...common} material={material} />
                : material.type === "text" && <DocForm {...common} parts={parts} name={material.name} onLogin={onLogin} onMade={setMade} />}
            </>
          )}
      </>
    );
  }

  return (
    <>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={async (e) => { e.preventDefault(); setOver(false); read(await droppedFiles(e.dataTransfer)); }}
      >
        <b>{reading ? "Читаем файл…" : "Выберите или перетащите файл"}</b>
        Лекция, готовый тест или список слов: PDF, Word, TXT, Excel, CSV, колода Anki
        <input type="file" hidden multiple accept={MATERIAL_ACCEPT} disabled={reading} onChange={(e) => { read([...(e.target.files ?? [])]); e.target.value = ""; }} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="field">
        <label htmlFor="add-text">Или вставьте текст</label>
        <textarea
          id="add-text"
          className="plain"
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Конспект, вопросы с вариантами или строки «слово — перевод»"
          spellCheck={false}
        />
      </div>
      {text.trim() && <button className="btn primary" onClick={() => setMaterial(fromText(text))}>Дальше</button>}
      <div className="btn-row">
        <button className="btn" onClick={onManual}>Вписать карточку</button>
        <label className="btn" style={{ cursor: "pointer" }}>
          Выбрать папку
          <input
            type="file"
            hidden
            ref={(el) => el?.setAttribute("webkitdirectory", "")}
            onChange={(e) => { read([...(e.target.files ?? [])]); e.target.value = ""; }}
          />
        </label>
      </div>
    </>
  );
}
