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

interface DeckRow { id: string; room_id: string; name: string; lang: string | null; kind: string | null; added_by: string | null; rev: number; created_at: number; restricted: number }
/** Who is asking; "manage" is the room admin or the server admin, who see every deck. */
export interface Asker { id: string; manage: boolean }
interface ProposalRow {
  id: number; deck_id: string; author_id: string | null; by_admin: number; action: Action; card_id: string | null;
  data: string | null; status: Status; created_at: number; decided_at: number | null;
}

export function makeShared(db: DB) {
  const q = {
    decks: db.prepare(`SELECT d.id, d.name, d.lang, d.kind, d.rev, d.created_at, d.added_by, d.restricted, u.login AS added_login,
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
    /** the people a deck is for: everyone in the room, or the chosen ones with the room admin and whoever added it */
    audience: db.prepare(`SELECT COUNT(*) AS n FROM room_members m JOIN room_decks d ON d.room_id = m.room_id JOIN rooms r ON r.id = d.room_id
      WHERE d.id = ? AND (d.restricted = 0 OR m.user_id = r.owner_id OR m.user_id = d.added_by
        OR EXISTS (SELECT 1 FROM room_deck_access a WHERE a.deck_id = d.id AND a.user_id = m.user_id))`),
    hasAccess: db.prepare("SELECT 1 FROM room_deck_access WHERE deck_id = ? AND user_id = ?"),
    accessOfRoom: db.prepare("SELECT a.deck_id, a.user_id FROM room_deck_access a JOIN room_decks d ON d.id = a.deck_id WHERE d.room_id = ?"),
    accessOf: db.prepare("SELECT user_id FROM room_deck_access WHERE deck_id = ?"),
    results: db.prepare("SELECT r.*, u.login FROM room_results r JOIN users u ON u.id = r.user_id WHERE r.deck_id = ?"),
    // a better share of right answers wins; with the same share, the longer test
    saveResult: db.prepare(`INSERT INTO room_results (deck_id, room_id, user_id, best_right, best_total, last_right, last_total, at)
      VALUES ($deck, $room, $user, $right, $total, $right, $total, $at)
      ON CONFLICT (deck_id, user_id) DO UPDATE SET
        best_right = CASE WHEN $right * best_total > best_right * $total OR ($right * best_total = best_right * $total AND $total > best_total) THEN $right ELSE best_right END,
        best_total = CASE WHEN $right * best_total > best_right * $total OR ($right * best_total = best_right * $total AND $total > best_total) THEN $total ELSE best_total END,
        last_right = $right, last_total = $total, tries = tries + 1, at = $at`),
    setRestricted: db.prepare("UPDATE room_decks SET restricted = ? WHERE id = ?"),
    clearAccess: db.prepare("DELETE FROM room_deck_access WHERE deck_id = ?"),
    /** only people who are in the room right now */
    grant: db.prepare("INSERT OR IGNORE INTO room_deck_access (deck_id, room_id, user_id) SELECT ?, room_id, user_id FROM room_members WHERE room_id = ? AND user_id = ?"),
  };

  const sees = (d: Pick<DeckRow, "id" | "restricted" | "added_by">, v: Asker) =>
    v.manage || !d.restricted || d.added_by === v.id || !!q.hasAccess.get(d.id, v.id);
  /** A deck the person may not see answers the same as one that doesn't exist. */
  const deckOf = (roomId: string, deckId: string, v: Asker) => {
    const d = q.deck.get(deckId, roomId) as DeckRow | undefined;
    if (!d || !sees(d, v)) throw new SharedError(404, "Тема не найдена");
    return d;
  };
  const proposalOf = (roomId: string, pid: number, v: Asker) => {
    const p = q.proposal.get(pid, roomId) as unknown as ProposalRow | undefined;
    if (!p || !sees(q.deck.get(p.deck_id, roomId) as unknown as DeckRow, v)) throw new SharedError(404, "Голосование не найдено");
    return p;
  };
  /** null = everyone in the room */
  const setAudience = (roomId: string, deckId: string, members: string[] | null) => {
    q.setRestricted.run(members ? 1 : 0, deckId);
    q.clearAccess.run(deckId);
    for (const id of members ?? []) q.grant.run(deckId, roomId, id);
  };
  const tally = (pid: number) => q.tally.get(pid) as { yes: number; no: number };
  const audienceOf = (deckId: string) => (q.audience.get(deckId) as { n: number }).n;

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
    tx(db, () => {
      for (const p of open) {
        const members = audienceOf(p.deck_id);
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

    list(roomId: string, v: Asker, now: number) {
      settle(roomId, now);
      const chosen = new Map<string, string[]>();
      if (v.manage)
        for (const a of q.accessOfRoom.all(roomId) as unknown as { deck_id: string; user_id: string }[])
          chosen.set(a.deck_id, [...(chosen.get(a.deck_id) ?? []), a.user_id]);
      const rows = q.decks.all(roomId) as unknown as (DeckRow & { added_login: string | null; cards: number; open: number })[];
      return rows.filter((d) => sees(d, v)).map((d) => ({
        id: d.id, name: d.name, lang: d.lang, kind: d.kind, rev: d.rev, cards: d.cards, open: d.open,
        addedBy: d.added_login, addedById: d.added_by, createdAt: d.created_at,
        // who it is for is the room admin's business; null = everyone
        ...(v.manage ? { for: d.restricted ? (chosen.get(d.id) ?? []) : null } : {}),
      }));
    },

    add(roomId: string, userId: string, deck: { name: string; lang?: string; kind?: string; cards: Record<string, unknown>[]; for?: string[] | null }, now: number) {
      if ((q.deckCount.get(roomId) as { n: number }).n >= MAX_DECKS) throw new SharedError(409, `В комнате уже ${MAX_DECKS} тем`);
      const cards = deck.cards.map(cleanCard).filter((c): c is SharedCard => !!c);
      if (!cards.length) throw new SharedError(400, "В теме нет карточек");
      if (cards.length > MAX_CARDS) throw new SharedError(400, `Слишком большая тема: максимум ${MAX_CARDS} карточек`);
      const id = randomUUID();
      tx(db, () => {
        q.insertDeck.run(id, roomId, deck.name.trim().slice(0, 200), deck.lang ?? null, deck.kind === "subject" ? "subject" : null, userId, now);
        cards.forEach((c, i) => q.insertCard.run(randomUUID(), id, JSON.stringify(c), 1, i + 1));
        if (deck.for) setAudience(roomId, id, deck.for);
      });
      return { id };
    },

    /** The same people for one or several decks at once; replaces what was chosen before. */
    setAccess(roomId: string, deckIds: string[], members: string[] | null, v: Asker) {
      if (!v.manage) throw new SharedError(403, "Выбирать, кому видна тема, может только админ комнаты");
      tx(db, () => {
        for (const id of new Set(deckIds)) {
          deckOf(roomId, id, v);
          setAudience(roomId, id, members);
        }
      });
    },

    saveResult(roomId: string, deckId: string, v: Asker, right: number, total: number, now: number) {
      deckOf(roomId, deckId, v);
      if (right > total) throw new SharedError(400, "Правильных ответов больше, чем вопросов");
      q.saveResult.run({ $deck: deckId, $room: roomId, $user: v.id, $right: right, $total: total, $at: now });
    },

    /** Everyone's test results, the best first. */
    results(roomId: string, deckId: string, v: Asker) {
      deckOf(roomId, deckId, v);
      const rows = q.results.all(deckId) as unknown as
        { user_id: string; login: string; best_right: number; best_total: number; last_right: number; last_total: number; tries: number; at: number }[];
      return rows
        .map((r) => ({ id: r.user_id, login: r.login, right: r.best_right, total: r.best_total, lastRight: r.last_right, lastTotal: r.last_total, tries: r.tries, at: r.at }))
        .sort((a, b) => b.right / b.total - a.right / a.total || b.total - a.total || a.login.localeCompare(b.login));
    },

    /** Removing a whole deck is not voted on: the person who added it or the room admin does it. */
    remove(roomId: string, deckId: string, v: Asker) {
      const d = deckOf(roomId, deckId, v);
      if (d.added_by !== v.id && !v.manage) throw new SharedError(403, "Убрать тему может тот, кто её добавил, или админ комнаты");
      q.removeDeck.run(deckId);
    },

    view(roomId: string, deckId: string, v: Asker, now: number) {
      settle(roomId, now);
      const d = deckOf(roomId, deckId, v);
      const cards = (q.cards.all(deckId) as unknown as { id: string; data: string }[]).map((c) => ({ id: c.id, ...(JSON.parse(c.data) as SharedCard) }));
      const members = audienceOf(deckId);
      const proposals = (q.proposals.all(deckId, now - 7 * 86_400_000) as unknown as (ProposalRow & { author: string | null })[]).map((p) => {
        const t = tally(p.id);
        const mine = q.myVote.get(p.id, v.id) as { yes: number } | undefined;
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
        ...(v.manage ? { for: d.restricted ? (q.accessOf.all(deckId) as unknown as { user_id: string }[]).map((a) => a.user_id) : null } : {}),
      };
    },

    /** Everything a copy needs to catch up: all cards with their state and the deck's revision. */
    changes(roomId: string, deckId: string, v: Asker, now: number) {
      settle(roomId, now);
      const d = deckOf(roomId, deckId, v);
      const cards = (q.allCards.all(deckId) as unknown as { id: string; data: string; rev: number; deleted: number }[]).map((c) => ({
        id: c.id, rev: c.rev, deleted: !!c.deleted, ...(JSON.parse(c.data) as SharedCard),
      }));
      return { id: d.id, name: d.name, lang: d.lang, kind: d.kind, rev: d.rev, cards };
    },

    propose(roomId: string, deckId: string, author: Asker & { isRoomAdmin: boolean }, p: { action: Action; cardId?: string; card?: Record<string, unknown> }, now: number) {
      deckOf(roomId, deckId, author);
      if ((q.openCount.get(deckId) as { n: number }).n >= MAX_OPEN) throw new SharedError(429, "Слишком много открытых голосований в этой теме");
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
      } else if ((q.cardCount.get(deckId) as { n: number }).n >= MAX_CARDS) throw new SharedError(409, `В теме уже ${MAX_CARDS} карточек`);
      const id = tx(db, () => {
        const pid = Number(q.insertProposal.run(deckId, author.id, author.isRoomAdmin ? 1 : 0, p.action, p.action === "add" ? null : p.cardId!, data, now).lastInsertRowid);
        // the author is for their own change
        q.vote.run(pid, author.id, 1);
        return pid;
      });
      settle(roomId, now);
      return { id, status: (q.proposal.get(id, roomId) as unknown as ProposalRow).status };
    },

    vote(roomId: string, pid: number, v: Asker, yes: boolean, now: number) {
      const p = proposalOf(roomId, pid, v);
      if (p.status !== "open") throw new SharedError(409, "Голосование уже закончилось");
      q.vote.run(pid, v.id, yes ? 1 : 0);
      settle(roomId, now);
      return { status: (q.proposal.get(pid, roomId) as unknown as ProposalRow).status };
    },

    withdraw(roomId: string, pid: number, v: Asker, now: number) {
      const p = proposalOf(roomId, pid, v);
      if (p.author_id !== v.id) throw new SharedError(403, "Отозвать может только автор");
      q.setStatus.run("withdrawn", now, pid);
    },
  };
}
