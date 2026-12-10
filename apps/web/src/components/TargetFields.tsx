import type { Deck } from "@kaytadan/core";
import { LANGS } from "./DeckSheet";

export interface Target {
  /** "new" or a topic's id */
  id: string;
  name: string;
  lang: string;
}

export const startTarget = (decks: Deck[], topicId: string | undefined, name: string, lang: string): Target => ({
  id: topicId && decks.some((d) => d.id === topicId) ? topicId : "new",
  name,
  lang,
});

/** Where to put new cards: a new topic (with a name and a language) or an existing one. */
export function TargetFields({ decks, value, onChange, withLang, langLabel = "Язык слов" }: {
  decks: Deck[]; value: Target; onChange: (t: Target) => void; withLang?: boolean; langLabel?: string;
}) {
  return (
    <>
      <div className="field">
        <label htmlFor="to-topic">В какую тему</label>
        <select id="to-topic" value={value.id} onChange={(e) => onChange({ ...value, id: e.target.value })}>
          <option value="new">Новая тема</option>
          {decks.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>
      {value.id === "new" && (
        <div className={withLang ? "field-row" : undefined}>
          <div className="field">
            <label htmlFor="to-name">Название темы</label>
            <input id="to-name" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} maxLength={200} autoComplete="off" placeholder="например, Биология" />
          </div>
          {withLang && (
            <div className="field">
              <label htmlFor="to-lang">{langLabel}</label>
              <select id="to-lang" value={value.lang} onChange={(e) => onChange({ ...value, lang: e.target.value })}>
                {LANGS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
              </select>
            </div>
          )}
        </div>
      )}
    </>
  );
}
