import { useState } from "react";
import type { Deck } from "@kaytadan/core";
import { db, uid, updateDeck } from "../lib/db";
import { useUi } from "../lib/ui";
import { LIMITS, stamp } from "../lib/clock";
import { Sheet } from "./Sheet";

export const LANGS: [string, string][] = [
  ["en-US", "Английский"], ["ru-RU", "Русский"], ["kk-KZ", "Казахский"], ["tr-TR", "Турецкий"],
  ["de-DE", "Немецкий"], ["fr-FR", "Французский"], ["es-ES", "Испанский"], ["it-IT", "Итальянский"],
  ["zh-CN", "Китайский"], ["ko-KR", "Корейский"], ["ja-JP", "Японский"], ["ar-SA", "Арабский"],
];

interface Props {
  open: boolean;
  deck?: Deck;
  onClose: () => void;
  onCreated?: (id: string) => void;
}

export function DeckSheet({ open, deck, onClose, onCreated }: Props) {
  return (
    <Sheet open={open} title={deck ? "Колода" : "Новая колода"} onClose={onClose}>
      <DeckForm key={deck?.id ?? "new"} deck={deck} onClose={onClose} onCreated={onCreated} />
    </Sheet>
  );
}

function DeckForm({ deck, onClose, onCreated }: Omit<Props, "open">) {
  const { toast } = useUi();
  const [name, setName] = useState(deck?.name ?? "");
  const [subject, setSubject] = useState(deck?.kind === "subject");
  const [lang, setLang] = useState(deck?.lang ?? "en-US");
  const pickKind = (s: boolean) => {
    setSubject(s);
    if (!deck) setLang(s ? "ru-RU" : "en-US");
  };

  const archive = async () => {
    if (!deck) return;
    await updateDeck(deck.id, { archived: !deck.archived });
    toast(deck.archived ? `«${deck.name}» снова в списке` : `«${deck.name}» в архиве`, {
      label: "Отменить",
      run: () => updateDeck(deck.id, { archived: !!deck.archived }),
    });
    onClose();
  };
  const remove = async () => {
    if (!deck) return;
    await updateDeck(deck.id, { deleted: true });
    toast(`«${deck.name}» удалена`, { label: "Отменить", run: () => updateDeck(deck.id, { deleted: false }) });
    onClose();
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return toast("Введите название");
    const now = stamp();
    if (deck) {
      await db.decks.update(deck.id, { name: n, lang, kind: subject ? "subject" : undefined, updatedAt: now });
      toast("Колода сохранена");
    } else {
      const id = uid();
      await db.decks.add({ id, name: n, lang, ...(subject ? { kind: "subject" as const } : {}), createdAt: now, updatedAt: now });
      toast(`Колода «${n}» создана`);
      onCreated?.(id);
    }
    onClose();
  };

  return (
    <form style={{ display: "grid", gap: 12 }} onSubmit={save}>
      <div className="field">
        <label htmlFor="d-name">Название</label>
        <input id="d-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.deckName} autoFocus autoComplete="off" placeholder={subject ? "например, История · даты" : "например, IELTS · глаголы"} />
      </div>
      <div className="field">
        <span className="label">Что учим</span>
        <div className="seg" role="group" aria-label="Что учим" style={{ ["--n" as string]: 2 }}>
          <button type="button" aria-pressed={!subject} onClick={() => pickKind(false)}>Язык</button>
          <button type="button" aria-pressed={subject} onClick={() => pickKind(true)}>Предмет</button>
        </div>
        <small className="note">{subject ? "Карточки «вопрос — ответ»: даты, термины, формулы." : "Карточки «слово — перевод», с транскрипцией и словарём."}</small>
      </div>
      <div className="field">
        <label htmlFor="d-lang">{subject ? "Язык озвучки" : "Язык слов (для озвучки)"}</label>
        <select id="d-lang" value={lang} onChange={(e) => setLang(e.target.value)}>
          {LANGS.map(([v, n]) => (
            <option key={v} value={v}>{n}</option>
          ))}
        </select>
      </div>
      <button type="submit" className="btn primary" style={{ minHeight: 50 }}>{deck ? "Сохранить" : "Создать"}</button>
      {deck && (
        <div className="danger-zone">
          <button type="button" className="btn" onClick={archive}>{deck.archived ? "Вернуть из архива" : "В архив"}</button>
          <button type="button" className="btn danger" onClick={remove}>Удалить колоду</button>
        </div>
      )}
    </form>
  );
}
