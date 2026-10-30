import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { Card, Deck } from "@kaytadan/core";
import { db } from "./lib/db";
import { useUi } from "./lib/ui";
import { Study } from "./screens/Study";
import { Decks } from "./screens/Decks";
import { Stats } from "./screens/Stats";
import { Profile } from "./screens/Profile";
import { WordSheet } from "./components/WordSheet";
import { ImportSheet } from "./components/ImportSheet";
import { DeckSheet } from "./components/DeckSheet";
import { IconCards, IconChart, IconDecks, IconPlus, IconUser } from "./components/Icons";

type Tab = "study" | "decks" | "stats" | "me";
const DECK_KEY = "kaytadan-deck";

export function App() {
  const { haptic } = useUi();
  const [tab, setTab] = useState<Tab>("study");
  const [deckId, setDeckIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(DECK_KEY);
    } catch {
      return null;
    }
  });
  const [wordSheet, setWordSheet] = useState<{ card?: Card } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deckSheet, setDeckSheet] = useState<{ deck?: Deck } | null>(null);

  const allDecks = useLiveQuery(() => db.decks.toArray(), []);
  const decks = (allDecks ?? []).filter((d) => !d.deleted && !d.archived).sort((a, b) => a.createdAt - b.createdAt);
  const current = decks.find((d) => d.id === deckId) ?? decks[0];

  const pickDeck = (id: string) => {
    setDeckIdState(id);
    try {
      localStorage.setItem(DECK_KEY, id);
    } catch {
      /* ignore */
    }
  };
  const go = (t: Tab) => {
    setTab(t);
    haptic(5);
  };

  const tabs: [Tab, string, typeof IconCards][] = [["study", "Учить", IconCards], ["decks", "Колоды", IconDecks]];
  const tabs2: [Tab, string, typeof IconCards][] = [["stats", "Прогресс", IconChart], ["me", "Настройки", IconUser]];
  const tabBtn = ([t, label, Icon]: [Tab, string, typeof IconCards]) => (
    <button key={t} className="tab" aria-current={tab === t ? "page" : undefined} onClick={() => go(t)}>
      <Icon width={24} height={24} />
      {label}
    </button>
  );

  return (
    <div className="shell">
      <main className="screen" key={tab}>
        {tab === "study" && allDecks && (
          <Study
            deck={current}
            decks={decks}
            onPickDeck={pickDeck}
            onEdit={(card) => setWordSheet({ card })}
            onAddWords={() => setWordSheet({})}
            onGoDecks={() => go("decks")}
          />
        )}
        {tab === "decks" && (
          <Decks
            onOpen={(d) => {
              if (d.archived) db.decks.update(d.id, { archived: false });
              pickDeck(d.id);
              go("study");
            }}
            onNewDeck={() => setDeckSheet({})}
            onEditDeck={(deck) => setDeckSheet({ deck })}
            onImport={() => setImportOpen(true)}
          />
        )}
        {tab === "stats" && <Stats />}
        {tab === "me" && <Profile />}
      </main>

      <nav className="tabs" aria-label="Разделы">
        {tabs.map(tabBtn)}
        <button className="fab" aria-label="Добавить слово" onClick={() => (decks.length ? setWordSheet({}) : setDeckSheet({}))}>
          <IconPlus width={24} height={24} />
        </button>
        {tabs2.map(tabBtn)}
      </nav>

      <WordSheet open={!!wordSheet} card={wordSheet?.card} decks={decks} defaultDeckId={current?.id} onClose={() => setWordSheet(null)} />
      <ImportSheet open={importOpen} decks={decks} onClose={() => setImportOpen(false)} onDone={(id) => { pickDeck(id); setTab("decks"); }} />
      <DeckSheet open={!!deckSheet} deck={deckSheet?.deck} onClose={() => setDeckSheet(null)} onCreated={pickDeck} />
    </div>
  );
}
