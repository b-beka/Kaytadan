import { useState } from "react";
import { ANKI_ROLES, ankiToKaytadan, cleanField, guessRoles, readApkg, type AnkiCollection, type AnkiRole, type OpenSql } from "@kaytadan/core";
import { db, uid } from "../lib/db";
import { stamp } from "../lib/clock";
import { mimeFromName, prepareMedia, type MediaRow } from "../lib/media";
import { plural, useUi } from "../lib/ui";
import { LANGS } from "./DeckSheet";

/** sql.js (SQLite in WebAssembly) is loaded only when an Anki deck is imported. */
async function sqlOpener(): Promise<OpenSql> {
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([import("sql.js"), import("sql.js/dist/sql-wasm.wasm?url")]);
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  return async (bytes) => {
    const d = new SQL.Database(bytes);
    return {
      all(sql) {
        const res = d.exec(sql);
        if (!res.length) return [];
        const { columns, values } = res[0];
        return values.map((v) => Object.fromEntries(columns.map((c, i) => [c, v[i]])));
      },
      close: () => d.close(),
    };
  };
}

export function AnkiImport({ onDone }: { onDone: (deckId: string) => void }) {
  const { toast } = useUi();
  const [col, setCol] = useState<AnkiCollection | null>(null);
  const [fileName, setFileName] = useState("");
  const [roles, setRoles] = useState<Record<string, AnkiRole[]>>({});
  const [lang, setLang] = useState("en-US");
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  const read = async (f: File | undefined) => {
    if (!f) return;
    setFileName(f.name);
    setBusy("Читаем колоду…");
    try {
      const c = await readApkg(new Uint8Array(await f.arrayBuffer()), await sqlOpener());
      setCol(c);
      setRoles(Object.fromEntries(c.notetypes.map((nt) => [nt.id, guessRoles(nt.fields)])));
    } catch (e) {
      setCol(null);
      toast((e as Error).message || "Не удалось прочитать колоду");
    } finally {
      setBusy(null);
    }
  };

  const run = async () => {
    if (!col) return;
    try {
      // cards already imported from these Anki notes are skipped
      const existing = new Set((await db.cards.filter((c) => !c.deleted && !!c.origin).toArray()).map((c) => c.origin!));
      // pictures and recordings the notes refer to: unpacked in batches, hashed, kept in memory until the cards are saved
      const needed = new Set<string>();
      for (const n of col.notes) for (const f of n.fields) {
        const c = cleanField(f);
        c.sounds.forEach((s) => col.mediaNames.has(s) && mimeFromName(s) && needed.add(s));
        c.images.forEach((s) => col.mediaNames.has(s) && mimeFromName(s) && needed.add(s));
      }
      const names = [...needed];
      const refs = new Map<string, string>();
      const rows: MediaRow[] = [];
      for (let i = 0; i < names.length; i += 100) {
        setBusy(`Готовим картинки и звук… ${Math.min(i + 100, names.length)} из ${names.length}`);
        for (const [name, bytes] of col.extractMedia(names.slice(i, i + 100))) {
          const row = await prepareMedia(bytes, mimeFromName(name)!);
          if (row) {
            rows.push(row);
            refs.set(name, `media:${row.id}`);
          }
        }
      }
      setBusy("Добавляем карточки…");
      const r = ankiToKaytadan(col, roles, { now: stamp(), newId: uid, mediaRef: (n) => refs.get(n), lang, existingOrigins: existing });
      const usedDecks = new Set(r.cards.map((c) => c.deckId));
      const usedMedia = new Set(r.cards.flatMap((c) => [c.audioUrl, c.image]).filter(Boolean));
      // everything in one transaction: a failed import leaves nothing behind (no stray media to upload)
      await db.transaction("rw", [db.decks, db.cards, db.reviews, db.media], async () => {
        await db.decks.bulkAdd(r.decks.filter((d) => usedDecks.has(d.id)));
        await db.cards.bulkAdd(r.cards);
        await db.reviews.bulkAdd(r.reviews);
        for (const m of rows) if (usedMedia.has(`media:${m.id}`) && !(await db.media.get(m.id))) await db.media.put(m);
      });
      const extra = [
        r.duplicates && `уже были: ${r.duplicates}`,
        r.suspended && `приостановленные в Anki: ${r.suspended}`,
        r.skipped && `без слова: ${r.skipped}`,
      ].filter(Boolean);
      toast(`Импортировано ${r.cards.length} ${plural(r.cards.length, "слово", "слова", "слов")}${extra.length ? ` · пропущено — ${extra.join(", ")}` : ""}`);
      onDone(r.cards[0]?.deckId ?? "");
    } catch (e) {
      toast((e as Error).message || "Не удалось импортировать");
    } finally {
      setBusy(null);
    }
  };

  const usedTypes = col ? col.notetypes.filter((nt) => col.notes.some((n) => n.mid === nt.id)) : [];
  const sample = (mid: string) => col?.notes.find((n) => n.mid === mid);
  const progressCount = col ? col.cards.filter((c) => c.type === 2).length : 0;

  return (
    <>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); read(e.dataTransfer.files[0]); }}
      >
        <b>{fileName || "Выберите колоду Anki (.apkg)"}</b>
        В Anki: Файл → Экспорт → «Колода Anki (.apkg)». Переносятся слова, картинки, звук, прогресс и история ответов.
        <input type="file" hidden accept=".apkg,.colpkg" onChange={(e) => read(e.target.files?.[0])} />
      </label>
      {busy && <p className="note" aria-live="polite">{busy}</p>}

      {col && !busy && (
        <>
          <div className="set">
            <div className="set-row"><span><b>Колоды</b><small>{[...new Set(col.cards.map((c) => col.decks.get(c.did) ?? "Anki"))].map((n) => n.split("::").join(" › ")).join(", ")}</small></span></div>
            <div className="set-row"><span><b>{col.notes.length} {plural(col.notes.length, "запись", "записи", "записей")}</b><small>из них с прогрессом повторений: {progressCount} · медиафайлов: {col.mediaNames.size}</small></span></div>
          </div>

          {usedTypes.map((nt) => {
            const s = sample(nt.id);
            return (
              <div key={nt.id}>
                <div className="label" style={{ marginBottom: 6 }}>Поля типа «{nt.name}»</div>
                <div className="table-wrap">
                  <table>
                    <tbody>
                      {nt.fields.map((f, i) => (
                        <tr key={i}>
                          <td>{f}</td>
                          <td>
                            <select
                              value={roles[nt.id]?.[i] ?? "skip"}
                              aria-label={`Поле ${f}`}
                              onChange={(e) => setRoles((r) => ({ ...r, [nt.id]: (r[nt.id] ?? []).map((x, k) => (k === i ? (e.target.value as AnkiRole) : x)) }))}
                            >
                              {ANKI_ROLES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
                            </select>
                          </td>
                          <td className="muted">{s ? cleanField(s.fields[i] ?? "").text.slice(0, 40) : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}

          <div className="field">
            <label htmlFor="anki-lang">Язык слов (для озвучки и словарей)</label>
            <select id="anki-lang" value={lang} onChange={(e) => setLang(e.target.value)}>
              {LANGS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
            </select>
          </div>
          <p className="note">Из каждой записи Anki получится одна карточка. Обратные карточки Anki не переносятся — их заменяет настройка «Обратные карточки».</p>
          <button className="btn primary" style={{ minHeight: 50 }} onClick={run}>
            Импортировать {col.notes.length} {plural(col.notes.length, "запись", "записи", "записей")}
          </button>
        </>
      )}
    </>
  );
}
