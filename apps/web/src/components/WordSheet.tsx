import { useRef, useState } from "react";
import type { Card, Deck } from "@kaytadan/core";
import { db, editCard, makeCard, setCardDeleted, touchCard, type WordInput } from "../lib/db";
import { useUi } from "../lib/ui";
import { LIMITS, stamp } from "../lib/clock";
import { Sheet } from "./Sheet";

interface Props {
  open: boolean;
  card?: Card;
  decks: Deck[];
  defaultDeckId?: string;
  onClose: () => void;
}

export function WordSheet({ open, card, decks, defaultDeckId, onClose }: Props) {
  return (
    <Sheet open={open} title={card ? "Карточка" : "Новое слово"} onClose={onClose}>
      <WordForm key={card?.id ?? "new"} card={card} decks={decks} defaultDeckId={defaultDeckId} onClose={onClose} />
    </Sheet>
  );
}

const empty = (): WordInput => ({ word: "", translation: "", ipa: "", pos: "", example: "", note: "" });

function WordForm({ card, decks, defaultDeckId, onClose }: Omit<Props, "open">) {
  const { toast, haptic } = useUi();
  const [deckId, setDeckId] = useState(card?.deckId ?? defaultDeckId ?? decks[0]?.id ?? "");
  const [f, setF] = useState<WordInput>(() =>
    card
      ? { word: card.word, translation: card.translation ?? "", ipa: card.ipa ?? "", pos: card.pos ?? "", example: card.example ?? "", note: card.note ?? "" }
      : empty(),
  );
  const wordRef = useRef<HTMLInputElement>(null);
  const set = (k: keyof WordInput) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  const save = async (more: boolean) => {
    if (!f.word.trim()) {
      wordRef.current?.focus();
      toast("Введите слово");
      return;
    }
    if (!deckId) {
      toast("Сначала создайте колоду");
      return;
    }
    const now = stamp();
    if (card) {
      const edited = editCard(card, f, now);
      await db.cards.put(deckId === card.deckId ? edited : touchCard({ ...edited, deckId }, ["deck"], now));
      toast("Карточка сохранена");
      onClose();
      return;
    }
    await db.cards.add(makeCard(deckId, f, now));
    haptic(8);
    toast(`«${f.word.trim()}» добавлено`);
    if (more) {
      setF(empty());
      wordRef.current?.focus();
    } else onClose();
  };

  const remove = async () => {
    if (!card) return;
    await setCardDeleted(card.id, true);
    onClose();
    toast(`«${card.word}» удалено`, { label: "Отменить", run: () => setCardDeleted(card.id, false) });
  };

  return (
    <form
      style={{ display: "grid", gap: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        save(false);
      }}
    >
      {decks.length > 1 && (
        <div className="field">
          <label htmlFor="w-deck">Колода</label>
          <select id="w-deck" value={deckId} onChange={(e) => setDeckId(e.target.value)}>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor="w-word">Слово</label>
        <input id="w-word" ref={wordRef} value={f.word} onChange={set("word")} maxLength={LIMITS.word} autoComplete="off" autoFocus={!card} placeholder="например, serendipity" />
      </div>
      <div className="field">
        <label htmlFor="w-tr">Перевод</label>
        <input id="w-tr" value={f.translation} onChange={set("translation")} maxLength={LIMITS.text} autoComplete="off" placeholder="можно добавить позже" />
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor="w-ipa">Транскрипция</label>
          <input id="w-ipa" value={f.ipa} onChange={set("ipa")} maxLength={200} autoComplete="off" placeholder="/ˌserənˈdɪpɪti/" />
        </div>
        <div className="field">
          <label htmlFor="w-pos">Часть речи</label>
          <input id="w-pos" value={f.pos} onChange={set("pos")} maxLength={100} autoComplete="off" placeholder="сущ., глагол…" />
        </div>
      </div>
      <div className="field">
        <label htmlFor="w-ex">Пример</label>
        <input id="w-ex" value={f.example} onChange={set("example")} maxLength={LIMITS.text} autoComplete="off" placeholder="предложение со словом" />
      </div>
      <div className="field">
        <label htmlFor="w-note">Заметка</label>
        <input id="w-note" value={f.note} onChange={set("note")} maxLength={LIMITS.text} autoComplete="off" placeholder="правило, ассоциация…" />
      </div>
      <p className="note">Пустые поля приложение дополнит из словаря, когда подключится к вашему серверу.</p>
      <button type="submit" className="btn primary" style={{ minHeight: 50 }}>{card ? "Сохранить" : "Добавить"}</button>
      {!card && <button type="button" className="btn" style={{ minHeight: 46 }} onClick={() => save(true)}>Добавить и ввести следующее</button>}
      {card && <button type="button" className="btn danger" style={{ minHeight: 46 }} onClick={remove}>Удалить карточку</button>}
    </form>
  );
}
