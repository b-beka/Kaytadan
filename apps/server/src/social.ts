/** Friends: requests, a personal link, privacy, and progress numbers built from the synced reviews and cards. */
import { tx, type DB } from "./db.ts";
import { newInviteCode } from "./crypto.ts";

const DAY = 86_400_000;
/** The rating covers the last 7 days, so it does not depend on anyone's time zone. */
export const RATING_DAYS = 7;
/** Requests one account may have waiting at once, so nobody can flood others. */
export const MAX_OUTGOING = 50;
export const MAX_FRIENDS = 500;

export interface Stats {
  /** days in a row with at least one answer, counting today or yesterday */
  streak: number;
  /** cards in long-term review */
  learned: number;
  reviews7: number;
  correct7: number;
  /** 1 point per answer and 1 more per correct answer, over the last 7 days */
  points7: number;
  lastAt: number | null;
}
export interface Person {
  id: string;
  login: string;
}
export interface BoardRow extends Person {
  me: boolean;
  hidden: boolean;
  stats: Stats | null;
}
export type RequestResult = "sent" | "friends";

export class SocialError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Day "YYYY-MM-DD" of a moment in a time zone. */
function dayKey(fmt: Intl.DateTimeFormat, at: number): string {
  return fmt.format(at);
}

/** Streak from a set of active days: counts back from today, or from yesterday if today has nothing yet. */
export function streakOf(days: Set<string>, now: number, tz: string): number {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  let t = now;
  if (!days.has(dayKey(fmt, t))) t -= DAY;
  let n = 0;
  while (days.has(dayKey(fmt, t))) {
    n++;
    t -= DAY;
  }
  return n;
}

export function makeSocial(db: DB) {
  const q = {
    code: db.prepare("SELECT code FROM friend_codes WHERE user_id = ?"),
    insertCode: db.prepare("INSERT INTO friend_codes (user_id, code) VALUES (?, ?)"),
    byCode: db.prepare("SELECT u.id, u.login FROM friend_codes c JOIN users u ON u.id = c.user_id WHERE c.code = ?"),
    byLogin: db.prepare("SELECT id, login FROM users WHERE login = ?"),

    isFriend: db.prepare("SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?"),
    friendCount: db.prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = ?"),
    addFriend: db.prepare("INSERT OR IGNORE INTO friends (user_id, friend_id, since) VALUES (?, ?, ?)"),
    dropFriend: db.prepare("DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)"),
    friends: db.prepare("SELECT u.id, u.login, f.since FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.login"),

    request: db.prepare("SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?"),
    outgoingCount: db.prepare("SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ?"),
    addRequest: db.prepare("INSERT OR IGNORE INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)"),
    dropRequest: db.prepare("DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?"),
    incoming: db.prepare("SELECT u.id, u.login, r.created_at AS at FROM friend_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? ORDER BY r.created_at DESC"),
    outgoing: db.prepare("SELECT u.id, u.login, r.created_at AS at FROM friend_requests r JOIN users u ON u.id = r.to_id WHERE r.from_id = ? ORDER BY r.created_at DESC"),

    profile: db.prepare("SELECT hide_progress, tz FROM profiles WHERE user_id = ?"),
    upsertHide: db.prepare("INSERT INTO profiles (user_id, hide_progress) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET hide_progress = excluded.hide_progress"),
    upsertTz: db.prepare("INSERT INTO profiles (user_id, tz) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET tz = excluded.tz"),

    // answers that were not undone; "at" is when the answer was given
    reviewsSince: db.prepare(`SELECT json_extract(data, '$.at') AS at, json_extract(data, '$.grade') AS grade FROM records
      WHERE user_id = ? AND kind = 'review' AND COALESCE(json_extract(data, '$.deleted'), 0) = 0 AND json_extract(data, '$.at') >= ?`),
    lastReview: db.prepare(`SELECT MAX(json_extract(data, '$.at')) AS at FROM records
      WHERE user_id = ? AND kind = 'review' AND COALESCE(json_extract(data, '$.deleted'), 0) = 0`),
    // cards in review state, not deleted and not in a deleted deck
    learned: db.prepare(`SELECT COUNT(*) AS n FROM records c
      WHERE c.user_id = ? AND c.kind = 'card' AND json_extract(c.data, '$.state') = 'rev' AND COALESCE(json_extract(c.data, '$.deleted'), 0) = 0
        AND NOT EXISTS (SELECT 1 FROM records d WHERE d.user_id = c.user_id AND d.kind = 'deck' AND d.id = json_extract(c.data, '$.deckId')
          AND COALESCE(json_extract(d.data, '$.deleted'), 0) = 1)`),
  };

  const profileOf = (userId: string) => {
    const r = q.profile.get(userId) as { hide_progress: number; tz: string | null } | undefined;
    return { hidden: !!r?.hide_progress, tz: r?.tz || "Asia/Almaty" };
  };
  const areFriends = (a: string, b: string) => !!q.isFriend.get(a, b);

  const befriend = (a: string, b: string, now: number) => {
    if ((q.friendCount.get(a) as { n: number }).n >= MAX_FRIENDS || (q.friendCount.get(b) as { n: number }).n >= MAX_FRIENDS)
      throw new SocialError(409, "Достигнут предел друзей");
    q.addFriend.run(a, b, now);
    q.addFriend.run(b, a, now);
    q.dropRequest.run(a, b);
    q.dropRequest.run(b, a);
  };

  function stats(userId: string, now: number): Stats {
    const { tz } = profileOf(userId);
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    const rows = q.reviewsSince.all(userId, now - 400 * DAY) as unknown as { at: number; grade: number }[];
    const days = new Set<string>();
    let reviews7 = 0, correct7 = 0;
    const from = now - RATING_DAYS * DAY;
    for (const r of rows) {
      days.add(dayKey(fmt, r.at));
      if (r.at >= from && r.at <= now + DAY) {
        reviews7++;
        if (r.grade > 0) correct7++;
      }
    }
    const last = (q.lastReview.get(userId) as { at: number | null }).at;
    return {
      streak: streakOf(days, now, tz),
      learned: (q.learned.get(userId) as { n: number }).n,
      reviews7,
      correct7,
      points7: reviews7 + correct7,
      lastAt: last ?? null,
    };
  }

  return {
    /** The personal code behind the "add me as a friend" link; made on first use. */
    myCode(userId: string): string {
      const row = q.code.get(userId) as { code: string } | undefined;
      if (row) return row.code;
      for (;;) {
        const code = newInviteCode();
        try {
          q.insertCode.run(userId, code);
          return code;
        } catch {
          /* the same code twice is unlikely; try another */
        }
      }
    },

    /** Sends a request by login or link code. If the other person already asked, both become friends at once. */
    request(fromId: string, target: { login?: string; code?: string }, now: number): { result: RequestResult; person: Person } {
      const person = (target.code ? q.byCode.get(target.code.trim().toUpperCase()) : q.byLogin.get(target.login?.trim() ?? "")) as Person | undefined;
      if (!person) throw new SocialError(404, target.code ? "Ссылка недействительна" : "Пользователь с таким логином не найден");
      if (person.id === fromId) throw new SocialError(400, "Нельзя добавить в друзья самого себя");
      return tx(db, () => {
        if (areFriends(fromId, person.id)) return { result: "friends" as const, person };
        if (q.request.get(person.id, fromId)) {
          befriend(fromId, person.id, now);
          return { result: "friends" as const, person };
        }
        if (!q.request.get(fromId, person.id) && (q.outgoingCount.get(fromId) as { n: number }).n >= MAX_OUTGOING)
          throw new SocialError(429, "Слишком много неотвеченных заявок");
        q.addRequest.run(fromId, person.id, now);
        return { result: "sent" as const, person };
      });
    },

    accept(userId: string, fromId: string, now: number) {
      tx(db, () => {
        if (!q.request.get(fromId, userId)) throw new SocialError(404, "Заявка не найдена");
        befriend(userId, fromId, now);
      });
    },
    decline: (userId: string, fromId: string) => void q.dropRequest.run(fromId, userId),
    cancel: (userId: string, toId: string) => void q.dropRequest.run(userId, toId),
    remove: (userId: string, friendId: string) => void q.dropFriend.run(userId, friendId, friendId, userId),

    list(userId: string) {
      return {
        friends: q.friends.all(userId) as unknown as (Person & { since: number })[],
        incoming: q.incoming.all(userId) as unknown as (Person & { at: number })[],
        outgoing: q.outgoing.all(userId) as unknown as (Person & { at: number })[],
      };
    },

    profile: (userId: string) => profileOf(userId),
    setHidden: (userId: string, hidden: boolean) => void q.upsertHide.run(userId, hidden ? 1 : 0),
    setTz: (userId: string, tz: string) => void q.upsertTz.run(userId, tz),

    stats,
    areFriends,

    /** The viewer and their friends ranked by points over the last 7 days; hidden people show no numbers and go last. */
    board(userId: string, login: string, now: number): BoardRow[] {
      const people: Person[] = [{ id: userId, login }, ...(q.friends.all(userId) as unknown as Person[])];
      const rows = people.map((p) => {
        const me = p.id === userId;
        const hidden = !me && profileOf(p.id).hidden;
        return { id: p.id, login: p.login, me, hidden, stats: hidden ? null : stats(p.id, now) };
      });
      return rows.sort((a, b) => (b.stats?.points7 ?? -1) - (a.stats?.points7 ?? -1) || a.login.localeCompare(b.login));
    },
  };
}
