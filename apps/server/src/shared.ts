/**
 * Shared decks in a room. Anyone in the room can propose a change to a card (add, edit, delete);
 * the room decides by vote. Members can copy a deck to study it and later pull accepted changes.
 */
import { randomUUID } from "node:crypto";
import { tx, type DB } from "./db.ts";

export const VOTE_DAYS = 3;
const VOTE_MS = VOTE_DAYS * 86_400_000;
export const MAX_CARDS = 5000;
export const MAX_DECKS = 100;
const MAX_OPEN = 200;
/** Fields that travel with a shared card (no pictures or recordings: those are stored per user). */
export const SHARED_FIELDS = ["word", "translation", "ipa", "pos", "example", "note", "wrong"] as const;
export type SharedCard = { word: string } & Partial<Record<(typeof SHARED_FIELDS)[number], string>>;
type Action = "add" | "edit" | "delete";
type Status = "open" | "accepted" | "rejected" | "withdrawn";

export class SharedError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * The voting rule. A change passes when more than half of the people who voted are for it
 * (more than 30% when the room admin proposed it), with at least 3 votes (fewer in a smaller room).
 * Voting lasts 3 days; it ends earlier once the result cannot change any more.
 * More than half of the whole room being for it is always enough, even with fewer than 3 votes.
 */
export function decide(v: { yes: number; no: number; members: number; byAdmin: boolean; createdAt: number; now: number }): Status {
  const threshold = v.byAdmin ? 0.3 : 0.5;
  const members = Math.max(v.members, v.yes + v.no);
  const minVotes = Math.min(3, members);
  const votes = v.yes + v.no;
  const left = members - votes;
  const majority = v.yes > members / 2;
  // even if everyone who hasn't voted says "no", it still passes
  if ((votes >= minVotes || majority) && v.yes / members > threshold) return "accepted";
  // even if everyone who hasn't voted says "yes", it cannot pass
  if ((v.yes + left) / members <= threshold) return "rejected";
  if (v.now - v.createdAt < VOTE_MS) return "open";
  return majority || (votes >= minVotes && v.yes / votes > threshold) ? "accepted" : "rejected";
}

/** Keep only known fields, trimmed and with sane lengths; the word is required. */
export function cleanCard(c: Record<string, unknown>): SharedCard | null {
  const out: Record<string, string> = {};
  for (const f of SHARED_FIELDS) {
    const v = typeof c[f] === "string" ? (c[f] as string).trim().slice(0, f === "word" ? 500 : 2000) : "";
    if (v) out[f] = v;
  }
  return out.word ? (out as SharedCard) : null;
}

interface DeckRow { id: string; room_id: string; name: string; lang: string | null; kind: string | null; added_by: string | null; rev: number; created_at: number }
interface ProposalRow {
  id: number; deck_id: string; author_id: string | null; by_admin: number; action: Action; card_id: string | null;
  data: string | null; status: Status; created_at: number; decided_at: number | null;
}

export function makeShared(db: DB) {
  const q = {
    decks: db.prepare(`SELECT d.id, d.name, d.lang, d.kind, d.rev, d.created_at, d.added_by, u.login AS added_login,
        (SELECT COUNT(*) FROM room_cards c WHERE c.deck_id = d.id AND c.deleted = 0) AS cards,
        (SELECT COUNT(*) FROM room_proposals p WHERE p.deck_id = d.id AND p.status = 'open') AS open
      FROM room_decks d LEFT JOIN users u ON u.id = d.added_by WHERE d.room_id = ? ORDER BY d.created_at DESC`),
    deck: db.prepare("SELECT * FROM room_decks WHERE id = ? AND room_id = ?"),
    deckCount: db.prepare("SELECT COUNT(*) AS n FROM room_decks WHERE room_id = ?"),
    insertDeck: db.prepare("INSERT INTO room_decks (id, room_id, name, lang, kind, added_by, rev, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)"),
    removeDeck: db.prepare("DELETE FROM room_decks WHERE id = ?"),
    bumpRev: db.prepare("UPDATE room_decks SET rev = rev + 1 WHERE id = ? RETURNING rev"),

    cards: db.prepare("SELECT id, data, rev FROM room_cards WHERE deck_id = ? AND deleted = 0 ORDER BY sort"),
    /** every card ever in the deck, deleted too, so a copy can drop the ones the room removed */
    allCards: db.prepare("SELECT id, data, rev, deleted FROM room_cards WHERE deck_id = ? ORDER BY sort"),
    card: db.prepare("SELECT id, data, deleted FROM room_cards WHERE id = ? AND deck_id = ?"),
    cardCount: db.prepare("SELECT COUNT(*) AS n FROM room_cards WHERE deck_id = ? AND deleted = 0"),
    maxSort: db.prepare("SELECT COALESCE(MAX(sort), 0) AS n FROM room_cards WHERE deck_id = ?"),
    insertCard: db.prepare("INSERT INTO room_cards (id, deck_id, data, deleted, rev, sort) VALUES (?, ?, ?, 0, ?, ?)"),
    updateCard: db.prepare("UPDATE room_cards SET data = ?, rev = ? WHERE id = ?"),
    deleteCard: db.prepare("UPDATE room_cards SET deleted = 1, rev = ? WHERE id = ?"),

    openOfRoom: db.prepare(`SELECT p.* FROM room_proposals p JOIN room_decks d ON d.id = p.deck_id
      WHERE d.room_id = ? AND p.status = 'open'`),
    openCount: db.prepare("SELECT COUNT(*) AS n FROM room_proposals WHERE deck_id = ? AND status = 'open'"),
    proposals: db.prepare(`SELECT p.*, u.login AS author FROM room_proposals p LEFT JOIN users u ON u.id = p.author_id
      WHERE p.deck_id = ? AND (p.status = 'open' OR p.decided_at > ?) ORDER BY p.status = 'open' DESC, p.id DESC LIMIT 60`),
    proposal: db.prepare(`SELECT p.* FROM room_proposals p JOIN room_decks d ON d.id = p.deck_id WHERE p.id = ? AND d.room_id = ?`),
    insertProposal: db.prepare(`INSERT INTO room_proposals (deck_id, author_id, by_admin, action, card_id, data, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    setStatus: db.prepare("UPDATE room_proposals SET status = ?, decided_at = ? WHERE id = ? AND status = 'open'"),
    vote: db.prepare("INSERT INTO room_votes (proposal_id, user_id, yes) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET yes = excluded.yes"),
    tally: db.prepare("SELECT COALESCE(SUM(yes), 0) AS yes, COUNT(*) - COALESCE(SUM(yes), 0) AS no FROM room_votes WHERE proposal_id = ?"),
    myVote: db.prepare("SELECT yes FROM room_votes WHERE proposal_id = ? AND user_id = ?"),
    members: db.prepare("SELECT COUNT(*) AS n FROM room_members WHERE room_id = ?"),
  };

  const deckOf = (roomId: string, deckId: string) => {
    const d = q.deck.get(deckId, roomId) as DeckRow | undefined;
    if (!d) throw new SharedError(404, "Колода не найдена");
    return d;
  };
  const tally = (pid: number) => q.tally.get(pid) as { yes: number; no: number };
  const membersOf = (roomId: string) => (q.members.get(roomId) as { n: number }).n;

  /** Carry out an accepted change; the deck's revision goes up so copies know there is something new. */
  function apply(p: ProposalRow) {
    const rev = (q.bumpRev.get(p.deck_id) as { rev: number }).rev;
    if (p.action === "add" && p.data) {
      const sort = (q.maxSort.get(p.deck_id) as { n: number }).n + 1;
      q.insertCard.run(randomUUID(), p.deck_id, p.data, rev, sort);
    } else if (p.action === "edit" && p.card_id && p.data) q.updateCard.run(p.data, rev, p.card_id);
    else if (p.action === "delete" && p.card_id) q.deleteCard.run(rev, p.card_id);
  }

  /** Close the votes whose result is known (or whose time is up). Runs whenever a room's decks are looked at. */
  function settle(roomId: string, now: number) {
    const open = q.openOfRoom.all(roomId) as unknown as ProposalRow[];
    if (!open.length) return;
    const members = membersOf(roomId);
    tx(db, () => {
      for (const p of open) {
        const t = tally(p.id);
        const status = decide({ ...t, members, byAdmin: !!p.by_admin, createdAt: p.created_at, now });
        if (status === "open") continue;
        // a change to a card that is gone by now (removed by another vote) has nothing to do
        const card = p.card_id ? (q.card.get(p.card_id, p.deck_id) as { deleted: number } | undefined) : null;
        if (status === "accepted" && card?.deleted) {
          q.setStatus.run("rejected", now, p.id);
          continue;
        }
        if (q.setStatus.run(status, now, p.id).changes === 1 && status === "accepted") apply(p);
      }
    });
  }

  return {
    settle,

    list(roomId: string, now: number) {
      settle(roomId, now);
      return (q.decks.all(roomId) as unknown as (DeckRow & { added_login: string | null; cards: number; open: number })[]).map((d) => ({
        id: d.id, name: d.name, lang: d.lang, kind: d.kind, rev: d.rev, cards: d.cards, open: d.open,
        addedBy: d.added_login, addedById: d.added_by, createdAt: d.created_at,
      }));
    },

    add(roomId: string, userId: string, deck: { name: string; lang?: string; kind?: string; cards: Record<string, unknown>[] }, now: number) {
      if ((q.deckCount.get(roomId) as { n: number }).n >= MAX_DECKS) throw new SharedError(409, `В комнате уже ${MAX_DECKS} колод`);
      const cards = deck.cards.map(cleanCard).filter((c): c is SharedCard => !!c);
      if (!cards.length) throw new SharedError(400, "В колоде нет карточек");
      if (cards.length > MAX_CARDS) throw new SharedError(400, `Слишком большая колода: максимум ${MAX_CARDS} карточек`);
      const id = randomUUID();
      tx(db, () => {
        q.insertDeck.run(id, roomId, deck.name.trim().slice(0, 200), deck.lang ?? null, deck.kind === "subject" ? "subject" : null, userId, now);
        cards.forEach((c, i) => q.insertCard.run(randomUUID(), id, JSON.stringify(c), 1, i + 1));
      });
      return { id };
    },

    /** Removing a whole deck is not voted on: the person who added it or the room admin does it. */
    remove(roomId: string, deckId: string, userId: string, manage: boolean) {
      const d = deckOf(roomId, deckId);
      if (d.added_by !== userId && !manage) throw new SharedError(403, "Убрать колоду может тот, кто её добавил, или админ комнаты");
      q.removeDeck.run(deckId);
    },

    view(roomId: string, deckId: string, userId: string, now: number) {
      settle(roomId, now);
      const d = deckOf(roomId, deckId);
      const cards = (q.cards.all(deckId) as unknown as { id: string; data: string }[]).map((c) => ({ id: c.id, ...(JSON.parse(c.data) as SharedCard) }));
      const members = membersOf(roomId);
      const proposals = (q.proposals.all(deckId, now - 7 * 86_400_000) as unknown as (ProposalRow & { author: string | null })[]).map((p) => {
        const t = tally(p.id);
        const mine = q.myVote.get(p.id, userId) as { yes: number } | undefined;
        const before = p.card_id ? (q.card.get(p.card_id, deckId) as { data: string } | undefined) : undefined;
        return {
          id: p.id, action: p.action, cardId: p.card_id, status: p.status, author: p.author, authorId: p.author_id,
          byAdmin: !!p.by_admin, card: p.data ? (JSON.parse(p.data) as SharedCard) : null,
          // what the card looked like when it was proposed is not kept; the current text is shown next to the new one
          current: before && p.action !== "add" ? (JSON.parse(before.data) as SharedCard) : null,
          yes: t.yes, no: t.no, myVote: mine ? (mine.yes ? "yes" : "no") : null,
          createdAt: p.created_at, endsAt: p.created_at + VOTE_MS, decidedAt: p.decided_at,
        };
      });
      return {
        id: d.id, name: d.name, lang: d.lang, kind: d.kind, rev: d.rev, addedById: d.added_by,
        members, cards, proposals,
      };
    },

    /** Everything a copy needs to catch up: all cards with their state and the deck's revision. */
    changes(roomId: string, deckId: string, now: number) {
      settle(roomId, now);
      const d = deckOf(roomId, deckId);
      const cards = (q.allCards.all(deckId) as unknown as { id: string; data: string; rev: number; deleted: number }[]).map((c) => ({
        id: c.id, rev: c.rev, deleted: !!c.deleted, ...(JSON.parse(c.data) as SharedCard),
      }));
      return { id: d.id, name: d.name, lang: d.lang, kind: d.kind, rev: d.rev, cards };
    },

    propose(roomId: string, deckId: string, author: { id: string; isRoomAdmin: boolean }, p: { action: Action; cardId?: string; card?: Record<string, unknown> }, now: number) {
      deckOf(roomId, deckId);
      if ((q.openCount.get(deckId) as { n: number }).n >= MAX_OPEN) throw new SharedError(429, "Слишком много открытых голосований в этой колоде");
      let data: string | null = null;
      if (p.action !== "delete") {
        const c = p.card ? cleanCard(p.card) : null;
        if (!c) throw new SharedError(400, "Заполните слово или вопрос");
        data = JSON.stringify(c);
      }
      if (p.action !== "add") {
        const card = p.cardId ? (q.card.get(p.cardId, deckId) as { data: string; deleted: number } | undefined) : undefined;
        if (!card || card.deleted) throw new SharedError(404, "Карточка не найдена");
        if (p.action === "edit" && data === card.data) throw new SharedError(400, "Ничего не изменилось");
        if (p.action === "delete" && (q.cardCount.get(deckId) as { n: number }).n <= 1) throw new SharedError(400, "Нельзя удалить последнюю карточку");
      } else if ((q.cardCount.get(deckId) as { n: number }).n >= MAX_CARDS) throw new SharedError(409, `В колоде уже ${MAX_CARDS} карточек`);
      const id = tx(db, () => {
        const pid = Number(q.insertProposal.run(deckId, author.id, author.isRoomAdmin ? 1 : 0, p.action, p.action === "add" ? null : p.cardId!, data, now).lastInsertRowid);
        // the author is for their own change
        q.vote.run(pid, author.id, 1);
        return pid;
      });
      settle(roomId, now);
      return { id, status: (q.proposal.get(id, roomId) as unknown as ProposalRow).status };
    },

    vote(roomId: string, pid: number, userId: string, yes: boolean, now: number) {
      const p = q.proposal.get(pid, roomId) as unknown as ProposalRow | undefined;
      if (!p) throw new SharedError(404, "Голосование не найдено");
      if (p.status !== "open") throw new SharedError(409, "Голосование уже закончилось");
      q.vote.run(pid, userId, yes ? 1 : 0);
      settle(roomId, now);
      return { status: (q.proposal.get(pid, roomId) as unknown as ProposalRow).status };
    },

    withdraw(roomId: string, pid: number, userId: string, now: number) {
      const p = q.proposal.get(pid, roomId) as unknown as ProposalRow | undefined;
      if (!p) throw new SharedError(404, "Голосование не найдено");
      if (p.author_id !== userId) throw new SharedError(403, "Отозвать может только автор");
      q.setStatus.run("withdrawn", now, pid);
    },
  };
}
