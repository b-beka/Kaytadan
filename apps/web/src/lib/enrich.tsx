import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { acceptSuggestion, applyEnrichment, needsEnrichment, suggestionFits, type Card, type DictResult, type Suggestion } from "@kaytadan/core";
import { db, uid } from "./db";
import { api, ApiError } from "./api";
import { useAccount } from "./account";
import { useUi } from "./ui";
import { stamp } from "./clock";

// Background fill-in: while the own server is reachable, cards with empty fields are looked up one
// at a time. Only empty fields are filled; changes to existing content become suggestions.

const TICK_MS = 1500;
const PAUSE_MS = 60_000;
/** a card whose lookup failed waits this long before the next try; other cards go on meanwhile */
const RETRY_FAILED_SOURCE_MS = 60 * 60_000;
const RETRY_BAD_CARD_MS = 6 * 60 * 60_000;

/** "en-US" → "en" */
/** Subject decks (history, biology…) hold questions, not words: dictionaries have nothing to add. */
async function subjectDecks(): Promise<Set<string>> {
  return new Set((await db.decks.toArray()).filter((d) => d.kind === "subject").map((d) => d.id));
}

export const langCode = (l: string | undefined) => (l ?? "en").split("-")[0].toLowerCase();

export async function lookupWord(word: string, lang: string, to: string, tr?: string): Promise<DictResult> {
  const qs = new URLSearchParams({ word: word.slice(0, 100), lang: langCode(lang), to, ...(tr ? { tr: tr.slice(0, 200) } : {}) });
  return api<DictResult>(`/api/dict?${qs}`);
}

interface EnrichCtx {
  available: boolean;
  ai: boolean;
  waiting: number;
  open: Suggestion[];
  working: string | null;
  paused: string;
  accept: (s: Suggestion) => Promise<boolean>;
  reject: (s: Suggestion) => Promise<void>;
}
const Ctx = createContext<EnrichCtx | null>(null);
export function useEnrich(): EnrichCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useEnrich outside EnrichProvider");
  return v;
}

export function EnrichProvider({ children }: { children: ReactNode }) {
  const { user, server } = useAccount();
  const { prefs } = useUi();
  const [ai, setAi] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [paused, setPaused] = useState("");
  const busy = useRef(false);
  const pauseUntil = useRef(0);
  const retryAt = useRef(new Map<string, number>());
  const available = !!user && server === "online";

  const waiting =
    useLiveQuery(async () => {
      const subj = await subjectDecks();
      return db.cards.filter((c) => !subj.has(c.deckId) && needsEnrichment(c, Date.now())).count();
    }, []) ?? 0;
  const open = useLiveQuery(() => db.suggestions.where("status").equals("open").toArray(), []) ?? [];

  useEffect(() => {
    if (!available) return;
    api<{ ai: boolean }>("/api/dict/status").then((s) => setAi(s.ai)).catch(() => setAi(false));
  }, [available]);

  const step = useCallback(async () => {
    if (busy.current || Date.now() < pauseUntil.current) return;
    const t = Date.now();
    const subj = await subjectDecks();
    const card = await db.cards.filter((c) => !subj.has(c.deckId) && needsEnrichment(c, t) && (retryAt.current.get(c.id) ?? 0) <= t).first();
    if (!card) return;
    busy.current = true;
    setWorking(card.word);
    try {
      const deck = await db.decks.get(card.deckId);
      const res = await lookupWord(card.word, deck?.lang ?? prefs.speechLang, prefs.nativeLang, card.translation);
      if (res.failed?.length) retryAt.current.set(card.id, Date.now() + RETRY_FAILED_SOURCE_MS);
      await db.transaction("rw", db.cards, db.suggestions, async () => {
        const fresh = await db.cards.get(card.id);
        // the word or translation changed while we waited: this answer is about the old text
        if (!fresh || fresh.word !== card.word || (fresh.translation ?? "") !== (card.translation ?? "")) return;
        const out = applyEnrichment(fresh, res, stamp());
        await db.cards.put(out.card);
        for (const s of out.suggestions) {
          const dup = await db.suggestions.where("cardId").equals(card.id).filter((x) => x.field === s.field && x.to === s.to).count();
          if (!dup) await db.suggestions.add({ ...s, id: uid(), status: "open", createdAt: Date.now() });
        }
      });
      setPaused("");
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 0 || status === 429) {
        // no connection or too many requests: the whole queue waits a minute
        pauseUntil.current = Date.now() + PAUSE_MS;
        setPaused(status === 429 ? "Слишком много запросов — пауза на минуту" : "Нет связи с сервером — пауза на минуту");
      } else {
        // something about this card (e.g. an unusual language code): skip it for a while, go on with others
        retryAt.current.set(card.id, Date.now() + RETRY_BAD_CARD_MS);
      }
    } finally {
      busy.current = false;
      setWorking(null);
    }
  }, [prefs.speechLang, prefs.nativeLang]);

  // the timer only runs while something is waiting, so an empty queue costs nothing
  const hasWork = waiting > 0;
  useEffect(() => {
    if (!available || !prefs.autoEnrich || !hasWork) return;
    const t = window.setInterval(step, TICK_MS);
    return () => window.clearInterval(t);
  }, [available, prefs.autoEnrich, hasWork, step]);

  /** False when the card was edited since the suggestion was made — then it is dropped. */
  const accept = async (s: Suggestion) =>
    db.transaction("rw", db.cards, db.suggestions, async () => {
      const c = (await db.cards.get(s.cardId)) as Card | undefined;
      if (!c || !suggestionFits(c, s)) {
        await db.suggestions.update(s.id, { status: "rejected" });
        return false;
      }
      await db.cards.put(acceptSuggestion(c, s, stamp()));
      await db.suggestions.update(s.id, { status: "accepted" });
      return true;
    });
  const reject = async (s: Suggestion) => {
    await db.suggestions.update(s.id, { status: "rejected" });
  };

  return (
    <Ctx.Provider value={{ available, ai, waiting: prefs.autoEnrich ? waiting : 0, open, working, paused, accept, reject }}>
      {children}
    </Ctx.Provider>
  );
}
