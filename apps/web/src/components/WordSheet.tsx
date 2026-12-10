import { useEffect, useRef, useState } from "react";
import type { Card, Deck } from "@kaytadan/core";
import { db, editCard, makeCard, setCardDeleted, touchCard, type WordInput } from "../lib/db";
import { useUi } from "../lib/ui";
import { LIMITS, stamp } from "../lib/clock";
import { lookupWord, useEnrich } from "../lib/enrich";
import { Sheet } from "./Sheet";
import { SourceButton } from "./Source";

interface Props {
  open: boolean;
  card?: Card;
  /** prefilled word for a new card (e.g. shared from another app) */
  initialWord?: string;
  decks: Deck[];
  defaultDeckId?: string;
  onClose: () => void;
  onSource: (card: Card) => void;
}

export function WordSheet({ open, card, initialWord, decks, defaultDeckId, onClose, onSource }: Props) {
  return (
    <Sheet open={open} title={card ? "Карточка" : "Новая карточка"} onClose={onClose}>
      <WordForm key={card?.id ?? `new:${initialWord ?? ""}`} card={card} initialWord={initialWord} decks={decks} defaultDeckId={defaultDeckId} onClose={onClose} onSource={onSource} />
    </Sheet>
  );
}

const empty = (): WordInput => ({ word: "", translation: "", ipa: "", pos: "", example: "", note: "", wrong: "", usage: "" });

const fromCard = (c: Card): WordInput => ({
  word: c.word, translation: c.translation ?? "", ipa: c.ipa ?? "", pos: c.pos ?? "", example: c.example ?? "", note: c.note ?? "", wrong: c.wrong ?? "", usage: c.usage ?? "",
});

function WordForm({ card, initialWord, decks, defaultDeckId, onClose, onSource }: Omit<Props, "open">) {
  const { toast, haptic, prefs } = useUi();
  const { available } = useEnrich();
  const [looking, setLooking] = useState(false);
  const [deckId, setDeckId] = useState(card?.deckId ?? defaultDeckId ?? decks[0]?.id ?? "");
  const [f, setF] = useState<WordInput>(() =>
    card
      ? fromCard(card)
      : { ...empty(), word: initialWord ?? "" },
  );
  const opened = useRef(f);
  const wordRef = useRef<HTMLInputElement>(null);
  // opened from the app shortcut before the decks loaded: pick the current deck once they arrive
  useEffect(() => {
    if (!decks.length || decks.some((d) => d.id === deckId)) return;
    setDeckId(decks.some((d) => d.id === defaultDeckId) ? defaultDeckId! : decks[0].id);
  }, [decks, deckId, defaultDeckId]);
  const subject = decks.find((d) => d.id === deckId)?.kind === "subject";
  const set = (k: keyof WordInput) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  const save = async (more: boolean) => {
    if (!f.word.trim()) {
      wordRef.current?.focus();
      toast(subject ? "Введите вопрос" : "Введите слово");
      return;
    }
    if (!deckId) {
      toast("Сначала создайте тему");
      return;
    }
    const now = stamp();
    if (card) {
      // start from the latest version: background fill-in may have added fields while the sheet was open,
      // so only what was changed in this form is taken from it
      await db.transaction("rw", db.cards, async () => {
        const latest = (await db.cards.get(card.id)) ?? card;
        const form = fromCard(latest);
        for (const k of Object.keys(f) as (keyof WordInput)[]) if (f[k] !== opened.current[k]) form[k] = f[k]!;
        const edited = editCard(latest, form, now);
        await db.cards.put(deckId === latest.deckId ? edited : touchCard({ ...edited, deckId }, ["deck"], now));
      });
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

  // fills the empty form fields from dictionaries; the user can still edit before saving
  const fill = async () => {
    if (!f.word.trim()) return toast("Сначала введите слово");
    setLooking(true);
    try {
      const deck = decks.find((d) => d.id === deckId);
      const r = await lookupWord(f.word.trim(), deck?.lang ?? prefs.speechLang, prefs.nativeLang, f.translation || undefined);
      const add: Partial<WordInput> = { ipa: r.ipa, pos: r.pos, example: r.example, note: r.meaning, translation: r.translation };
      setF((s) => {
        const next = { ...s };
        for (const k of Object.keys(add) as (keyof WordInput)[]) if (add[k] && !next[k]) next[k] = add[k]!;
        return next;
      });
      toast(r.typo ? `Возможно, правильно: ${r.typo}` : r.sources.length ? `Заполнено из: ${r.sources.join(", ")}` : "В словарях не нашлось");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setLooking(false);
    }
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
          <label htmlFor="w-deck">Тема</label>
          <select id="w-deck" value={deckId} onChange={(e) => setDeckId(e.target.value)}>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor="w-word">{subject ? "Вопрос" : "Слово"}</label>
        <input id="w-word" ref={wordRef} value={f.word} onChange={set("word")} maxLength={LIMITS.word} autoComplete="off" autoFocus={!card} placeholder={subject ? "например, Основание Казахского ханства" : "например, serendipity"} />
      </div>
      <div className="field">
        <label htmlFor="w-tr">{subject ? "Ответ" : "Перевод"}</label>
        <input id="w-tr" value={f.translation} onChange={set("translation")} maxLength={LIMITS.text} autoComplete="off" placeholder={subject ? "например, 1465" : "можно добавить позже"} />
      </div>
      {!subject && <div className="field-row">
        <div className="field">
          <label htmlFor="w-ipa">Транскрипция</label>
          <input id="w-ipa" value={f.ipa} onChange={set("ipa")} maxLength={200} autoComplete="off" placeholder="/ˌserənˈdɪpɪti/" />
        </div>
        <div className="field">
          <label htmlFor="w-pos">Часть речи</label>
          <input id="w-pos" value={f.pos} onChange={set("pos")} maxLength={100} autoComplete="off" placeholder="сущ., глагол…" />
        </div>
      </div>}
      <div className="field">
        <label htmlFor="w-ex">Пример</label>
        <input id="w-ex" value={f.example} onChange={set("example")} maxLength={LIMITS.text} autoComplete="off" placeholder={subject ? "пояснение или контекст" : "предложение со словом"} />
      </div>
      {(subject || !!card?.wrong) && (
        <div className="field">
          <label htmlFor="w-wrong">Неверные варианты для теста</label>
          <textarea className="plain" id="w-wrong" rows={3} value={f.wrong} onChange={(e) => setF((x) => ({ ...x, wrong: e.target.value }))} maxLength={LIMITS.text} placeholder="по одному в строке; если пусто — варианты возьмутся из других карточек" />
        </div>
      )}
      {!!card?.usage && (
        <div className="field">
          <label htmlFor="w-usage">Предложения с переводом</label>
          <textarea className="plain" id="w-usage" rows={4} value={f.usage} onChange={(e) => setF((x) => ({ ...x, usage: e.target.value }))} maxLength={LIMITS.text} placeholder="по одному в строке: предложение | перевод" />
        </div>
      )}
      <div className="field">
        <label htmlFor="w-note">Заметка</label>
        <input id="w-note" value={f.note} onChange={set("note")} maxLength={LIMITS.text} autoComplete="off" placeholder="правило, ассоциация…" />
      </div>
      {subject ? null : available ? (
        <button type="button" className="btn" style={{ minHeight: 42 }} onClick={fill} disabled={looking}>
          {looking ? "Ищем в словарях…" : "Заполнить пустые поля из словаря"}
        </button>
      ) : (
        <p className="note">Пустые поля приложение дополнит из словаря, когда подключится к вашему серверу.</p>
      )}
      {card && <SourceButton card={card} onClick={() => onSource(card)} className="btn" />}
      <button type="submit" className="btn primary" style={{ minHeight: 50 }}>{card ? "Сохранить" : "Добавить"}</button>
      {!card && <button type="button" className="btn" style={{ minHeight: 46 }} onClick={() => save(true)}>Добавить и ввести следующее</button>}
      {card && <button type="button" className="btn danger" style={{ minHeight: 46 }} onClick={remove}>Удалить карточку</button>}
    </form>
  );
}
