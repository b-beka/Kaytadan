/** Folders: topics with the same "group" are shown and studied together, but stay separate topics. */
import type { Deck } from "@kaytadan/core";
import { db } from "./db";
import { stamp } from "./clock";

const PREFIX = "group:";
export const groupScope = (name: string) => PREFIX + name;
/** The folder a study scope means; undefined for "all" and for a single topic. */
export const scopeGroup = (scope: string) => (scope.startsWith(PREFIX) ? scope.slice(PREFIX.length) : undefined);
/** The topic a study scope means; undefined for "all" and for a folder. */
export const scopeDeck = (scope: string) => (scope === "all" || scope.startsWith(PREFIX) ? undefined : scope);

export function decksInScope(scope: string, decks: Deck[]): Deck[] {
  const group = scopeGroup(scope);
  return scope === "all" ? decks : group !== undefined ? decks.filter((d) => d.group === group) : decks.filter((d) => d.id === scope);
}

export type Grouped<T> = { name?: string; items: T[] };
/** Folders in the place of their first topic; a topic without a folder is an entry of its own. */
export function grouped<T extends { deck: Deck }>(topics: T[], key: (t: T) => string | undefined = (t) => t.deck.group): Grouped<T>[] {
  const out: Grouped<T>[] = [];
  const byKey = new Map<string, Grouped<T>>();
  for (const t of topics) {
    const k = t.deck.group ? key(t) : undefined;
    const found = k !== undefined ? byKey.get(k) : undefined;
    if (found) {
      found.items.push(t);
      continue;
    }
    const entry: Grouped<T> = { name: t.deck.group, items: [t] };
    if (k !== undefined) byKey.set(k, entry);
    out.push(entry);
  }
  return out;
}

/** Put the chosen topics into the folder; with "old" the ones no longer chosen leave it (and the folder may get a new name). */
export async function saveGroup(name: string, ids: string[], old?: string) {
  const now = stamp();
  await db.transaction("rw", db.decks, async () => {
    for (const d of await db.decks.filter((x) => !x.deleted).toArray()) {
      let group = d.group;
      if (ids.includes(d.id)) group = name;
      // topics in the archive are not in the list, so they simply follow the folder
      else if (old !== undefined && d.group === old) group = d.archived && ids.length ? name : undefined;
      if (group !== d.group) await db.decks.update(d.id, { group, updatedAt: now });
    }
  });
}
