import { cardSentences, type Card } from "@kaytadan/core";

/** Example sentences of a card, each with its translation underneath when there is one. */
export function Sentences({ card }: { card: Card }) {
  const list = cardSentences(card);
  if (!list.length) return null;
  if (list.length === 1 && !list[0].t) return <p className="ex">{list[0].s}</p>;
  return (
    <ul className="uses">
      {list.map((p) => (
        <li key={p.s}>
          <span>{p.s}</span>
          {p.t && <small>{p.t}</small>}
        </li>
      ))}
    </ul>
  );
}
