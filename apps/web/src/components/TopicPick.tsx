import { useState } from "react";
import type { Deck } from "@kaytadan/core";
import { grouped } from "../lib/groups";
import { plural } from "../lib/ui";
import { IconChevronDown } from "./Icons";
import { PickList } from "./PickList";

const KEY = "kaytadan-picked-topics";
const read = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/**
 * Topics chosen for practice and tests, remembered between visits.
 * Opened from a topic that isn't among them (or with onlyDefault, e.g. a mode started from that topic), it starts with just that topic.
 */
export function useTopicPick(decks: Deck[], defaultDeckId?: string, onlyDefault = false) {
  const [ids, setIds] = useState<string[]>(() => {
    const has = (id: string) => decks.some((d) => d.id === id);
    const saved = read().filter(has);
    if (defaultDeckId && has(defaultDeckId) && (onlyDefault || !saved.includes(defaultDeckId))) return [defaultDeckId];
    return saved.length ? saved : decks[0] ? [decks[0].id] : [];
  });
  const set = (next: string[]) => {
    setIds(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  return [ids.filter((id) => decks.some((d) => d.id === id)), set] as const;
}

/** One or several topics; folders can be ticked whole. Folded into one line until opened. */
export function TopicPick({ decks, value, onChange, note }: { decks: Deck[]; value: string[]; onChange: (ids: string[]) => void; note?: string }) {
  const [open, setOpen] = useState(false);
  const chosen = decks.filter((d) => value.includes(d.id));
  const summary = !chosen.length
    ? "Выберите темы"
    : chosen.length === 1
      ? chosen[0].name
      : chosen.length === decks.length
        ? `Все темы (${chosen.length})`
        : `${chosen.length} ${plural(chosen.length, "тема", "темы", "тем")}: ${chosen.map((d) => d.name).join(", ")}`;
  const items = grouped(decks.map((deck) => ({ deck }))).flatMap((g) => g.items.map(({ deck }) => ({ id: deck.id, name: deck.name, group: g.name })));
  return (
    <div className="field">
      <span className="label">Темы</span>
      <button type="button" className="pick-sum" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{summary}</span>
        <IconChevronDown />
      </button>
      {open && <PickList label="Можно отметить несколько" items={items} value={value} onChange={onChange} />}
      {note && <span className="note">{note}</span>}
    </div>
  );
}
