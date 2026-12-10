import { useMemo, useState } from "react";
import { parseTest, rowsToTest, type Deck, type ParsedTest } from "@kaytadan/core";
import type { Material } from "../lib/material";
import { saveTestDeck, type SavedQuestion } from "../lib/tests";
import type { Keep } from "../lib/docs";
import { plural, useUi } from "../lib/ui";
import { startTarget, TargetFields } from "./TargetFields";

interface Props {
  decks: Deck[];
  topicId?: string;
  material: Extract<Material, { type: "text" | "table" }>;
  onDone: (deckId: string) => void;
}

/** A ready-made test: questions with their own answer options. */
export function TestForm({ decks, topicId, material, onDone }: Props) {
  const parsed = useMemo(() => (material.type === "table" ? rowsToTest(material.rows) : parseTest(material.text)), [material]);
  const [help, setHelp] = useState(false);
  const formats = help || !parsed.items.length;
  return (
    <>
      <TestPreview parsed={parsed} />
      {parsed.items.length > 0 && (parsed.skipped > 0 || help) && (
        <button type="button" className="link-btn" style={{ justifySelf: "start" }} onClick={() => setHelp((h) => !h)}>
          {help ? "Скрыть форматы" : "Какие форматы понимает приложение"}
        </button>
      )}
      {formats && (
        <ul className="note formats">
          <li><code>&lt;question&gt;</code> вопрос, затем <code>&lt;variant&gt;</code> варианты — первый вариант правильный.</li>
          <li>Нумерованные вопросы «1. …» и варианты «A) …» или «а) …». Правильный отмечен <code>*</code> или <code>+</code>, или ниже строка «Ответ: B», или в конце ключ «1-B, 2-C».</li>
          <li>Варианты строками «+ правильный» и «- неверный».</li>
          <li>Таблица: вопрос, правильный ответ, дальше неверные варианты по колонкам.</li>
        </ul>
      )}
      {parsed.items.length > 0 && <SaveTestForm items={parsed.items} decks={decks} topicId={topicId} defaultName={material.name} onSaved={onDone} />}
    </>
  );
}

function TestPreview({ parsed }: { parsed: ParsedTest }) {
  const { items, skipped } = parsed;
  if (!items.length)
    return <p className="note">Вопросы с отмеченным правильным ответом не нашлись. Подходят такие форматы:</p>;
  return (
    <div>
      <div className="label" style={{ marginBottom: 6 }}>
        Найдено {items.length} {plural(items.length, "вопрос", "вопроса", "вопросов")}
        {skipped > 0 && ` · пропущено ${skipped}: нет вариантов или не отмечен ответ`}
      </div>
      <QuestionList items={items} />
    </div>
  );
}

/** Questions with the right answer marked, to look through before saving. */
export function QuestionList({ items }: { items: SavedQuestion[] }) {
  return (
    <div className="list doc-cards">
      {items.slice(0, 50).map((it, i) => (
        <div className="item" key={i}>
          <b>{it.q}</b>
          <small className="t-right">✓ {it.a}</small>
          <small>{it.wrong.join(" · ")}</small>
        </div>
      ))}
    </div>
  );
}

/** Where to keep a test: a new topic or one of the user's topics. */
export function SaveTestForm({ items, keep, decks, topicId, defaultName, onSaved, onBack }: {
  items: SavedQuestion[]; keep?: Keep; decks: Deck[]; topicId?: string; defaultName: string; onSaved: (deckId: string) => void; onBack?: () => void;
}) {
  const { toast } = useUi();
  const [target, setTarget] = useState(() => startTarget(decks, topicId, defaultName, "ru-RU"));
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const r = await saveTestDeck(items, target.id, target.name, keep);
      toast(`Добавлено ${r.added} ${plural(r.added, "вопрос", "вопроса", "вопросов")}` + (r.skipped ? `, ${r.skipped} уже были в теме` : ""));
      onSaved(r.deckId);
    } catch {
      toast("Не удалось сохранить");
      setBusy(false);
    }
  };

  return (
    <>
      <TargetFields decks={decks} value={target} onChange={setTarget} />
      <p className="note">Каждый вопрос станет карточкой со своими вариантами ответа: его можно и учить, и проходить как тест.</p>
      <div className={onBack ? "btn-row" : "btn-one"}>
        {onBack && <button className="btn" onClick={onBack} disabled={busy}>Назад</button>}
        <button className="btn primary" onClick={save} disabled={busy}>
          Сохранить {items.length} {plural(items.length, "вопрос", "вопроса", "вопросов")}
        </button>
      </div>
    </>
  );
}
