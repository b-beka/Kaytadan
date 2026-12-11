import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { dayLoad, examPlan, startOfDay, type Card, type DayLoad, type Deck, type ExamPlan, type Review } from "@kaytadan/core";
import { db } from "./db";
import { useUi } from "./ui";

/** Current time that moves on its own, so cards due in a few minutes appear without a reload. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(t);
  }, [everyMs]);
  return now;
}

export interface Plan {
  /** every topic that is not deleted, oldest first, archived ones included */
  topics: { deck: Deck; load: DayLoad; /** set while there is an exam ahead */ exam?: ExamPlan }[];
  /** today's work in all topics outside the archive */
  sum: DayLoad;
  /** today's answers */
  today: Review[];
}

const EMPTY: DayLoad = { total: 0, fresh: 0, learn: 0, rev: 0, due: 0, known: 0 };

/** Today's work of several topics together. */
export function sumLoad(topics: { load: DayLoad }[]): DayLoad {
  const sum = { ...EMPTY };
  for (const t of topics) for (const k of Object.keys(sum) as (keyof DayLoad)[]) sum[k] += t.load[k];
  return sum;
}

/** What is planned for today in every topic; undefined while the data is loading. */
export function usePlan(): Plan | undefined {
  const { prefs } = useUi();
  const now = useNow();
  const dayStart = startOfDay(now);
  const decks = useLiveQuery(() => db.decks.toArray(), []);
  const cards = useLiveQuery(() => db.cards.toArray(), []);
  const today = useLiveQuery(() => db.reviews.where("at").aboveOrEqual(dayStart).filter((r) => !r.deleted).toArray(), [dayStart]);
  if (!decks || !cards || !today) return undefined;

  const newDone = new Map<string, number>();
  for (const r of today) if (r.state === "new") newDone.set(r.deckId, (newDone.get(r.deckId) ?? 0) + 1);
  const byDeck = new Map<string, Card[]>();
  for (const c of cards) {
    const list = byDeck.get(c.deckId);
    if (list) list.push(c);
    else byDeck.set(c.deckId, [c]);
  }
  const topics = decks
    .filter((d) => !d.deleted)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((deck) => {
      const list = byDeck.get(deck.id) ?? [], done = newDone.get(deck.id) ?? 0;
      const exam = examPlan(list, now, deck.exam, prefs.dailyNew, done);
      return { deck, exam, load: dayLoad(list, now, prefs.dailyNew, done, exam) };
    });
  return { topics, sum: sumLoad(topics.filter((t) => !t.deck.archived)), today };
}
