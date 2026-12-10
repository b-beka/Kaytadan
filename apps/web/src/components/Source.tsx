import { locate, sentences, type Card, type SourceRef } from "@kaytadan/core";
import { useSource } from "../lib/docs";
import { Sheet } from "./Sheet";

/** "Откуда это": shown only when the card's place in a material is known. */
export function SourceButton({ card, onClick, className = "src-btn" }: { card: Card; onClick: () => void; className?: string }) {
  const source = useSource(card);
  return source ? <button type="button" className={className} onClick={onClick}>Откуда это</button> : null;
}

/** A paragraph with the sentence that answers the card marked. */
function Marked({ text, card }: { text: string; card: Card }) {
  const list = sentences(text);
  const hit = list.length > 1 ? locate(list, card) : -1;
  return <>{list.map((s, i) => (i === hit ? <mark key={i}>{s}</mark> : s))}</>;
}

/** The paragraph a card was made from, with its neighbours. */
export function SourceSheet({ card, onClose, onOpen }: { card?: Card; onClose: () => void; onOpen: (deckId: string, ref: SourceRef) => void }) {
  return (
    <Sheet open={!!card} title="Откуда это" onClose={onClose}>
      {card && <Place card={card} onOpen={onOpen} />}
    </Sheet>
  );
}

function Place({ card, onOpen }: { card: Card; onOpen: (deckId: string, ref: SourceRef) => void }) {
  const source = useSource(card);
  if (!source) return null;
  const { ref, doc, pars } = source;
  return (
    <>
      <p className="note">{doc.name}{doc.parts > 1 ? ` · часть ${ref.part + 1} из ${doc.parts}` : ""}</p>
      <div className="reader src-place">
        {pars[ref.par - 1] && <p className="near">{pars[ref.par - 1]}</p>}
        <p className="here"><Marked text={pars[ref.par]} card={card} /></p>
        {pars[ref.par + 1] && <p className="near">{pars[ref.par + 1]}</p>}
      </div>
      <button className="btn" onClick={() => onOpen(doc.deckId, ref)}>Открыть материал</button>
    </>
  );
}
