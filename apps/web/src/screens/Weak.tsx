import { useEffect } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { parseSource, weakPlaces, type Card, type PracticeItem, type SourceRef, type WeakPlace } from "@kaytadan/core";
import { db } from "../lib/db";
import { practiceItems, useWeak, weakText } from "../lib/weak";
import { plural } from "../lib/ui";
import { SubHead } from "../components/SubHead";

interface Props {
  deckId: string;
  onBack: () => void;
  onPractice: (items: PracticeItem[]) => void;
  onEditCard: (card: Card) => void;
  onOpenPlace: (ref: SourceRef) => void;
}

/** What is forgotten most in a topic: sections of its materials to read again, and the cards themselves. */
export function Weak({ deckId, onBack, onPractice, onEditCard, onOpenPlace }: Props) {
  const weak = useWeak(deckId);
  const data = useLiveQuery(async () => {
    const [deck, cards] = await Promise.all([db.decks.get(deckId), db.cards.where("deckId").equals(deckId).filter((c) => !c.deleted).toArray()]);
    // only the parts that cards point to are read: a book can be long
    const refs = new Set(cards.flatMap((c) => { const r = parseSource(c.src); return r ? [`${r.doc}:${r.part}`] : []; }));
    const parts = (await db.parts.bulkGet([...refs])).filter((p) => p && !p.deleted);
    const docs = new Map((await db.docs.bulkGet([...new Set(parts.map((p) => p!.docId))])).flatMap((d) => (d && !d.deleted ? [[d.id, d] as const] : [])));
    const text = new Map(parts.filter((p) => docs.has(p!.docId)).map((p) => [p!.id, p!.text.split("\n")]));
    return { deck, cards, docs, text };
  }, [deckId]);
  const gone = !!data && (!data.deck || !!data.deck.deleted);
  useEffect(() => {
    if (gone) onBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);
  if (!weak || !data?.deck || gone) return null;

  const { deck, cards, docs, text } = data;
  const places = weakPlaces(weak, cards, (doc, part) => text.get(`${doc}:${part}`)).slice(0, 8);
  const items = practiceItems(weak.map((w) => w.card), [deck]).slice(0, 30);
  const placeName = (p: WeakPlace) => p.title || docs.get(p.doc)?.name || "Материал";
  const placeText = (p: WeakPlace) =>
    [`${p.weak} из ${p.total} ${plural(p.total, "карточки", "карточек", "карточек")} ${plural(p.weak, "забывается", "забываются", "забываются")}`, p.title && docs.get(p.doc)?.name].filter(Boolean).join(" · ");

  return (
    <>
      <SubHead title="Слабые места" note={deck.name} onBack={onBack} />
      {!weak.length ? (
        <div className="empty-state" style={{ height: "auto", paddingTop: 40 }}>
          <h3>Слабых мест нет</h3>
          <p>Здесь появляются карточки, которые вы забыли при повторении или не ответили в тесте.</p>
          <button className="btn" onClick={onBack}>К теме</button>
        </div>
      ) : (
        <>
          {items.length >= 2 && (
            <button className="btn primary topic-go" onClick={() => onPractice(items)}>
              Потренировать
              <small className="num">{items.length} {plural(items.length, "карточка", "карточки", "карточек")}, пока не вспомните все</small>
            </button>
          )}
          {places.length > 0 && (
            <>
              <div className="label group-title">Что перечитать</div>
              <div className="list">
                {places.map((p) => (
                  <button className="item plan-row" key={`${p.doc}:${p.part}:${p.par}`} onClick={() => onOpenPlace({ doc: p.doc, part: p.part, par: p.par })}>
                    <span>
                      <b>{placeName(p)}</b>
                      <small className="num">{placeText(p)}</small>
                    </span>
                    <span className="chev" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="label group-title">Карточки</div>
          <div className="list">
            {weak.slice(0, 50).map((w) => (
              <button className="item plan-row" key={w.card.id} onClick={() => onEditCard(w.card)}>
                <span>
                  <b>{w.card.word}</b>
                  <small>{w.card.translation || "без ответа"}</small>
                </span>
                <span className="muted num weak-n">{weakText(w)}</span>
              </button>
            ))}
          </div>
          <p className="hint-line">За последние 30 дней. Карточка уйдёт отсюда, когда вы вспомните её при повторении или ответите верно в тесте.</p>
        </>
      )}
    </>
  );
}
