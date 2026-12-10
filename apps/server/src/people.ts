/**
 * What the server's administrator sees about its members: account facts and study numbers.
 * Topic names are included; the text of cards, materials and exam dates is not.
 */
import { cardStages, recall, type Card, type Review, type Stages } from "@kaytadan/core";
import type { DB } from "./db.ts";
import type { makeSocial, Stats } from "./social.ts";

const DAY = 86_400_000;
/** Days on the activity chart of one person. */
export const CHART_DAYS = 14;

export interface PersonRow {
  id: string;
  login: string;
  isAdmin: boolean;
  createdAt: number;
  lastSeen: number | null;
  /** signed-in devices and browsers */
  devices: number;
  /** hides the progress from friends; the administrator still sees it */
  hidden: boolean;
  topics: number;
  cards: number;
  stats: Stats;
}
export interface PersonDetail extends PersonRow {
  stages: Stages;
  reviews: number;
  /** days with at least one answer, over the last 400 days */
  activeDays: number;
  memory: { answers: number; percent: number | null };
  days: { day: string; n: number }[];
  topicList: { id: string; name: string; archived: boolean; cards: number; learned: number }[];
  materials: number;
  friends: number;
  rooms: string[];
}

interface UserRow { id: string; login: string; is_admin: number; created_at: number; last_seen: number | null; devices: number }
interface DeckRow { id: string; name: string; archived: number | null }

export function makePeople(db: DB, social: ReturnType<typeof makeSocial>) {
  const USERS = `SELECT u.id, u.login, u.is_admin, u.created_at, COALESCE(MAX(s.last_seen_at), u.last_seen_at) AS last_seen,
      COUNT(CASE WHEN s.expires_at > ? THEN 1 END) AS devices
    FROM users u LEFT JOIN sessions s ON s.user_id = u.id`;
  const LIVE = "COALESCE(json_extract(data, '$.deleted'), 0) = 0";
  const q = {
    all: db.prepare(`${USERS} GROUP BY u.id`),
    one: db.prepare(`${USERS} WHERE u.id = ? GROUP BY u.id`),
    decks: db.prepare(`SELECT id, json_extract(data, '$.name') AS name, json_extract(data, '$.archived') AS archived
      FROM records WHERE user_id = ? AND kind = 'deck' AND ${LIVE}`),
    cards: db.prepare(`SELECT json_extract(data, '$.deckId') AS deckId, json_extract(data, '$.state') AS state, json_extract(data, '$.interval') AS interval
      FROM records WHERE user_id = ? AND kind = 'card' AND ${LIVE}`),
    reviews: db.prepare(`SELECT json_extract(data, '$.at') AS at, json_extract(data, '$.grade') AS grade, json_extract(data, '$.state') AS state
      FROM records WHERE user_id = ? AND kind = 'review' AND ${LIVE}`),
    materials: db.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id = ? AND kind = 'doc' AND ${LIVE}`),
    friends: db.prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = ?"),
    rooms: db.prepare("SELECT r.name FROM room_members m JOIN rooms r ON r.id = m.room_id WHERE m.user_id = ? ORDER BY r.name"),
  };

  /** Topics and their cards; cards of a deleted topic do not count, the same as on the person's own page. */
  function load(u: UserRow, now: number) {
    const decks = q.decks.all(u.id) as unknown as DeckRow[];
    const known = new Set(decks.map((d) => d.id));
    const cards = (q.cards.all(u.id) as unknown as Card[]).filter((c) => known.has(c.deckId));
    const stages = cardStages(cards);
    const row: PersonRow = {
      id: u.id, login: u.login, isAdmin: !!u.is_admin, createdAt: u.created_at, lastSeen: u.last_seen ?? null, devices: u.devices,
      hidden: social.profile(u.id).hidden, topics: decks.length, cards: cards.length,
      stats: { ...social.stats(u.id, now), learned: stages.young + stages.strong },
    };
    return { row, decks, cards, stages };
  }

  return {
    /** Everyone, the latest to open the app first. */
    list(now: number): PersonRow[] {
      return (q.all.all(now) as unknown as UserRow[]).map((u) => load(u, now).row)
        .sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0) || a.login.localeCompare(b.login));
    },

    one(id: string, now: number): PersonDetail | null {
      const u = q.one.get(now, id) as unknown as UserRow | undefined;
      if (!u) return null;
      const { row, decks, cards, stages } = load(u, now);
      const reviews = q.reviews.all(id) as unknown as Review[];
      const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: social.profile(id).tz });
      const perDay = new Map<string, number>();
      for (const r of reviews) {
        if (r.at < now - 400 * DAY) continue;
        const d = fmt.format(r.at);
        perDay.set(d, (perDay.get(d) ?? 0) + 1);
      }
      const inTopic = new Map<string, Card[]>(decks.map((d) => [d.id, []]));
      for (const c of cards) inTopic.get(c.deckId)!.push(c);
      return {
        ...row,
        stages,
        reviews: reviews.length,
        activeDays: perDay.size,
        memory: recall(reviews, now - 30 * DAY),
        days: Array.from({ length: CHART_DAYS }, (_, i) => {
          const day = fmt.format(now - (CHART_DAYS - 1 - i) * DAY);
          return { day, n: perDay.get(day) ?? 0 };
        }),
        topicList: decks
          .map((d) => {
            const mine = inTopic.get(d.id)!;
            return { id: d.id, name: d.name, archived: !!d.archived, cards: mine.length, learned: mine.filter((c) => c.state === "rev").length };
          })
          .sort((a, b) => Number(a.archived) - Number(b.archived) || b.cards - a.cards || a.name.localeCompare(b.name)),
        materials: (q.materials.get(id) as { n: number }).n,
        friends: (q.friends.get(id) as { n: number }).n,
        rooms: (q.rooms.all(id) as unknown as { name: string }[]).map((r) => r.name),
      };
    },
  };
}
