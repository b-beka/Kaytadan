import { useEffect, useState } from "react";
import { applyUsage, needsUsage, type Card, type Deck, type UsageResult } from "@kaytadan/core";
import { db } from "./db";
import { api, ApiError } from "./api";
import { langCode } from "./enrich";
import { useMeaningCheck } from "./meaning";
import { stamp } from "./clock";
import { useUi } from "./ui";

// Simple sentences with translations from the own server's AI. Asked in groups for the cards that come
// next in the session, so a free AI plan lasts, and kept on the card: each word is asked about once.

const GROUP = 10;
/** look this far ahead for cards to add to the group */
const AHEAD = 30;
/** ask when one of the nearest cards has no sentences yet */
const NEAR = 4;
const PAUSE_MS = 2 * 60_000;

const tried = new Set<string>();
let busy = false;
let pausedUntil = 0;

export function useUsage(queue: Card[], decks: Deck[]) {
  const { prefs } = useUi();
  const { available } = useMeaningCheck();
  const [, again] = useState(0);
  const on = available && prefs.autoEnrich;

  const langOf = (c: Card): string | null => {
    const d = decks.find((x) => x.id === c.deckId);
    if (!d || d.kind === "subject") return null;
    const lang = langCode(d.lang ?? prefs.speechLang);
    return lang === prefs.nativeLang ? null : lang;
  };
  const wants = (c: Card) => needsUsage(c) && !tried.has(c.id) && !!langOf(c);
  const first = on ? queue.slice(0, NEAR).find(wants) : undefined;
  const lang = first ? langOf(first) : null;
  const group = lang ? queue.slice(0, AHEAD).filter((c) => wants(c) && langOf(c) === lang).slice(0, GROUP) : [];
  const key = group.map((c) => c.id).join();

  useEffect(() => {
    if (!key || !lang || busy) return;
    const wait = pausedUntil - Date.now();
    if (wait > 0) {
      const t = window.setTimeout(() => again((n) => n + 1), wait);
      return () => window.clearTimeout(t);
    }
    busy = true;
    const items = group.map((c) => ({
      word: c.word,
      ...(c.translation ? { tr: c.translation.slice(0, 200) } : {}),
      // a long dictionary example is not worth translating: the new sentences are simpler
      ...(c.example && c.example.length <= (c.fieldSource.example === "dict" ? 90 : 200) ? { example: c.example } : {}),
    }));
    api<{ items: (UsageResult | null)[] }>("/api/ai/usage", { body: { items, lang, to: prefs.nativeLang } })
      .then(({ items: got }) =>
        db.transaction("rw", db.cards, async () => {
          for (const [i, c] of group.entries()) {
            tried.add(c.id);
            const r = got[i], fresh = await db.cards.get(c.id);
            // the word changed while we waited: the sentences are about the old one
            if (r && fresh && !fresh.deleted && fresh.word === c.word && fresh.translation === c.translation) await db.cards.put(applyUsage(fresh, r, items[i].example, stamp()));
          }
        }),
      )
      .catch((e) => {
        // an input the server refuses would be refused again; anything else is tried later
        if (e instanceof ApiError && e.status === 400) group.forEach((c) => tried.add(c.id));
        else pausedUntil = Date.now() + PAUSE_MS;
      })
      .finally(() => {
        busy = false;
        again((n) => n + 1);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  });
}
