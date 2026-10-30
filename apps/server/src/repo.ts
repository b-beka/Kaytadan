import { randomUUID } from "node:crypto";
import { tx, type DB } from "./db.ts";
import { newInviteCode, newToken, sha256 } from "./crypto.ts";

const DAY = 86_400_000;

export interface User {
  id: string;
  login: string;
  isAdmin: boolean;
  createdAt: number;
}
interface UserRow {
  id: string;
  login: string;
  password_hash: string;
  is_admin: number;
  created_at: number;
}
const toUser = (r: UserRow): User => ({ id: r.id, login: r.login, isAdmin: !!r.is_admin, createdAt: r.created_at });

/** All SQL lives here; every value goes through placeholders. */
export function makeRepo(db: DB) {
  const q = {
    userCount: db.prepare("SELECT COUNT(*) AS n FROM users"),
    userByLogin: db.prepare("SELECT id, login, password_hash, is_admin, created_at FROM users WHERE login = ?"),
    userById: db.prepare("SELECT id, login, password_hash, is_admin, created_at FROM users WHERE id = ?"),
    insertUser: db.prepare("INSERT INTO users (id, login, password_hash, is_admin, created_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?)"),
    setPassword: db.prepare("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?"),
    deleteUser: db.prepare("DELETE FROM users WHERE id = ?"),
    listUsers: db.prepare(`SELECT u.id, u.login, u.is_admin, u.created_at, COALESCE(MAX(s.last_seen_at), u.last_seen_at) AS last_seen
      FROM users u LEFT JOIN sessions s ON s.user_id = u.id GROUP BY u.id ORDER BY u.created_at`),
    seenUser: db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?"),

    insertSession: db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)"),
    sessionUser: db.prepare(`SELECT u.id, u.login, u.password_hash, u.is_admin, u.created_at, s.last_seen_at, s.expires_at
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`),
    touchSession: db.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?"),
    deleteSession: db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
    deleteSessionsExcept: db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?"),
    deleteSessionsOf: db.prepare("DELETE FROM sessions WHERE user_id = ?"),
    purgeSessions: db.prepare("DELETE FROM sessions WHERE expires_at < ?"),

    insertInvite: db.prepare("INSERT INTO invites (code, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)"),
    invite: db.prepare("SELECT code, expires_at, used_at FROM invites WHERE code = ?"),
    useInvite: db.prepare("UPDATE invites SET used_by = ?, used_at = ? WHERE code = ? AND used_at IS NULL"),
    listInvites: db.prepare(`SELECT i.code, i.created_at, i.expires_at, i.used_at, u.login AS used_by
      FROM invites i LEFT JOIN users u ON u.id = i.used_by ORDER BY i.created_at DESC LIMIT 50`),
    deleteInvite: db.prepare("DELETE FROM invites WHERE code = ? AND used_at IS NULL"),

    insertReset: db.prepare("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"),
    reset: db.prepare("SELECT user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?"),
    useReset: db.prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL"),
    dropResetsOf: db.prepare("DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL"),
  };

  return {
    hasUsers: () => (q.userCount.get() as { n: number }).n > 0,
    findByLogin: (login: string) => {
      const r = q.userByLogin.get(login) as UserRow | undefined;
      return r ? { user: toUser(r), passwordHash: r.password_hash } : null;
    },
    findById: (id: string) => {
      const r = q.userById.get(id) as UserRow | undefined;
      return r ? { user: toUser(r), passwordHash: r.password_hash } : null;
    },

    /**
     * Creates a user. All admission rules are checked inside one transaction:
     * the first user needs the setup code and becomes admin; later users need an unused invite
     * unless registration is open.
     */
    createUser(
      login: string,
      passwordHash: string,
      rules: { invite: string | null; openRegistration: boolean; setupOk: boolean },
      now: number,
    ): User {
      return tx(db, () => {
        const first = (q.userCount.get() as { n: number }).n === 0;
        if (first && !rules.setupOk) throw new Error("setup required");
        const id = randomUUID();
        q.insertUser.run(id, login, passwordHash, first ? 1 : 0, now, now);
        if (!first && !rules.openRegistration) {
          if (!rules.invite) throw new Error("invite required");
          if (q.useInvite.run(id, now, rules.invite).changes !== 1) throw new Error("invite already used");
        }
        return { id, login, isAdmin: first, createdAt: now };
      });
    },
    /** New password; any unused reset links for this user stop working. */
    setPassword: (userId: string, hash: string, now: number) =>
      tx(db, () => {
        q.setPassword.run(hash, now, userId);
        q.dropResetsOf.run(userId);
      }),
    deleteUser: (id: string) => q.deleteUser.run(id).changes === 1,
    listUsers: () =>
      (q.listUsers.all() as unknown as (UserRow & { last_seen: number | null })[]).map((r) => ({
        ...toUser(r),
        lastSeen: r.last_seen ?? null,
      })),

    createSession(userId: string, days: number, userAgent: string | undefined, now: number): string {
      const token = newToken();
      q.insertSession.run(sha256(token), userId, now, now, now + days * DAY, userAgent?.slice(0, 200) ?? null);
      q.seenUser.run(now, userId);
      return token;
    },
    /** Returns the user for a valid session and extends it (sliding expiry), or null. */
    sessionUser(token: string, days: number, now: number): User | null {
      const h = sha256(token);
      const r = q.sessionUser.get(h) as (UserRow & { last_seen_at: number; expires_at: number }) | undefined;
      if (!r) return null;
      if (r.expires_at < now) {
        q.deleteSession.run(h);
        return null;
      }
      if (now - r.last_seen_at > 60_000) {
        q.touchSession.run(now, now + days * DAY, h);
        q.seenUser.run(now, r.id);
      }
      return toUser(r);
    },
    deleteSession: (token: string) => q.deleteSession.run(sha256(token)),
    deleteOtherSessions: (userId: string, keepToken: string) => q.deleteSessionsExcept.run(userId, sha256(keepToken)),
    deleteAllSessions: (userId: string) => q.deleteSessionsOf.run(userId),
    purgeExpired: (now: number) => q.purgeSessions.run(now),

    createInvite(byUserId: string, days: number, now: number) {
      const code = newInviteCode();
      q.insertInvite.run(code, byUserId, now, now + days * DAY);
      return { code, expiresAt: now + days * DAY };
    },
    inviteState(code: string, now: number): "ok" | "missing" | "used" | "expired" {
      const r = q.invite.get(code) as { expires_at: number; used_at: number | null } | undefined;
      if (!r) return "missing";
      if (r.used_at) return "used";
      return r.expires_at < now ? "expired" : "ok";
    },
    listInvites: () =>
      (q.listInvites.all() as unknown as { code: string; created_at: number; expires_at: number; used_at: number | null; used_by: string | null }[]).map(
        (r) => ({ code: r.code, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at, usedBy: r.used_by }),
      ),
    deleteInvite: (code: string) => q.deleteInvite.run(code).changes === 1,

    /** Creates a one-time reset token; older unused tokens of this user stop working. */
    createReset(userId: string, hours: number, now: number): string {
      const token = newToken();
      tx(db, () => {
        q.dropResetsOf.run(userId);
        q.insertReset.run(sha256(token), userId, now, now + hours * 3_600_000);
      });
      return token;
    },
    /** Marks a reset token used and returns its user id, or null when invalid/expired/used. */
    consumeReset(token: string, now: number): string | null {
      const h = sha256(token);
      const r = q.reset.get(h) as { user_id: string; expires_at: number; used_at: number | null } | undefined;
      if (!r || r.used_at || r.expires_at < now) return null;
      return q.useReset.run(now, h).changes === 1 ? r.user_id : null;
    },
  };
}

export type Repo = ReturnType<typeof makeRepo>;
