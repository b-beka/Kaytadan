import { useState } from "react";
import { defaultRoles, dropHeader, parseLines, rowsToWords, type ColumnRole, type Deck, type ImportedWord } from "@kaytadan/core";
import { db, makeCard, uid } from "../lib/db";
import { plural, useUi } from "../lib/ui";
import { clip, LIMITS, stamp } from "../lib/clock";
import { baseName, type BatchFile, type Material } from "../lib/material";
import { LANGS } from "./DeckSheet";
import { startTarget, TargetFields } from "./TargetFields";

interface Common {
  decks: Deck[];
  topicId?: string;
  onDone: (deckId: string) => void;
}

const ROLE_NAMES: [ColumnRole, string][] = [["word", "Слово"], ["translation", "Перевод"], ["example", "Пример"], ["skip", "Пропустить"]];
const cardsText = (n: number) => `${n} ${plural(n, "карточка", "карточки", "карточек")}`;
const cardsAcc = (n: number) => `${n} ${plural(n, "карточку", "карточки", "карточек")}`;
// long cells are shortened so every card stays within the sync size limit
const safe = (w: ImportedWord) => ({ word: clip(w.word, LIMITS.word)!, translation: clip(w.translation, LIMITS.text), example: clip(w.example, LIMITS.text) });

/** A list of words from a text or a table: check the columns, choose a topic, add. */
export function WordsForm({ decks, topicId, material, onDone }: Common & { material: Extract<Material, { type: "text" | "table" }> }) {
  const { toast } = useUi();
  const [roleOverride, setRoleOverride] = useState<Record<number, ColumnRole>>({});
  const [target, setTarget] = useState(() => startTarget(decks, topicId, material.name, "en-US"));
  const [busy, setBusy] = useState(false);

  const rows = dropHeader(material.type === "table" ? material.rows : parseLines(material.text));
  const cols = Math.max(2, ...rows.map((r) => r.length));
  const roles = defaultRoles(cols).map((r, i) => roleOverride[i] ?? r);
  const words = rowsToWords(rows, roles);

  const run = async () => {
    if (!words.length) return toast(roles.includes("word") ? "Нет строк со словами" : "Выберите колонку со словом");
    setBusy(true);
    const now = stamp();
    let deckId = target.id;
    await db.transaction("rw", db.decks, db.cards, async () => {
      if (deckId === "new") {
        deckId = uid();
        await db.decks.add({ id: deckId, name: clip(target.name.trim(), LIMITS.deckName) || `Слова · ${new Date().toLocaleDateString("ru-RU")}`, lang: target.lang, createdAt: now, updatedAt: now });
      }
      await db.cards.bulkAdd(words.map((w, i) => makeCard(deckId, safe(w), now + i)));
    });
    toast(`Добавлено: ${cardsText(words.length)}`);
    onDone(deckId);
  };

  if (!rows.length) return <p className="note">Здесь нет строк со словами.</p>;
  return (
    <>
      <div>
        <div className="label" style={{ marginBottom: 6 }}>{rows.length} {plural(rows.length, "строка", "строки", "строк")}. Проверьте, что в какой колонке</div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {roles.map((r, i) => (
                  <th key={i}>
                    <select value={r} aria-label={`Колонка ${i + 1}`} onChange={(e) => setRoleOverride((o) => ({ ...o, [i]: e.target.value as ColumnRole }))}>
                      {ROLE_NAMES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
                    </select>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 6).map((r, ri) => (
                <tr key={ri}>{roles.map((_, i) => <td key={i}>{r[i] ?? ""}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <TargetFields decks={decks} value={target} onChange={setTarget} withLang />
      <button className="btn primary" onClick={run} disabled={busy}>Добавить {cardsAcc(words.length)}</button>
    </>
  );
}

/** Several word files at once: a topic for each, or everything in one. */
export function BatchForm({ decks, topicId, files, skipped, onDone }: Common & { files: BatchFile[]; skipped: number }) {
  const { toast } = useUi();
  const [one, setOne] = useState(!!topicId);
  const [target, setTarget] = useState(() => startTarget(decks, topicId, "", "en-US"));
  const [busy, setBusy] = useState(false);
  const total = files.reduce((n, f) => n + f.words.length, 0);
  const topics = files.filter((f) => f.words.length).length;

  const run = async () => {
    setBusy(true);
    const now = stamp();
    let first = "";
    await db.transaction("rw", db.decks, db.cards, async () => {
      const add = async (name: string, t: number) => {
        const id = uid();
        await db.decks.add({ id, name: clip(name.trim(), LIMITS.deckName) || "Слова", lang: target.lang, createdAt: t, updatedAt: t });
        return id;
      };
      const shared = one ? (target.id === "new" ? await add(target.name, now) : target.id) : "";
      let t = now;
      for (const f of files) {
        if (!f.words.length) continue;
        const deckId = shared || (await add(baseName(f.name), t));
        first ||= deckId;
        await db.cards.bulkAdd(f.words.map((w, i) => makeCard(deckId, safe(w), t + i)));
        t += f.words.length + 1;
      }
    });
    toast(one ? `Добавлено: ${cardsText(total)}` : `Создано ${topics} ${plural(topics, "тема", "темы", "тем")}: ${cardsText(total)}`);
    onDone(first);
  };

  return (
    <>
      <div>
        <div className="label" style={{ marginBottom: 6 }}>
          {cardsText(total)}{skipped > 0 && ` · пропущено других файлов: ${skipped}`}
        </div>
        <div className="list doc-cards">
          {files.map((f, i) => (
            <div className="item batch-item" key={i}>
              <b>{baseName(f.name)}</b>
              <span className="num">{f.words.length ? cardsText(f.words.length) : "слов не нашлось"}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="seg" role="group" aria-label="Как добавить" style={{ ["--n" as string]: 2 }}>
        <button aria-pressed={!one} onClick={() => setOne(false)}>Тема на каждый файл</button>
        <button aria-pressed={one} onClick={() => setOne(true)}>Всё в одну тему</button>
      </div>
      {one ? (
        <TargetFields decks={decks} value={target} onChange={setTarget} withLang />
      ) : (
        <div className="field">
          <label htmlFor="batch-lang">Язык слов</label>
          <select id="batch-lang" value={target.lang} onChange={(e) => setTarget({ ...target, lang: e.target.value })}>
            {LANGS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </div>
      )}
      <button className="btn primary" onClick={run} disabled={busy || !total}>Добавить {cardsAcc(total)}</button>
    </>
  );
}
