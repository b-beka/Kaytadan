import { DatabaseSync } from "node:sqlite";

/** Each entry upgrades the schema by one version (PRAGMA user_version). Never edit old entries — append. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    login TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    password_changed_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE invites (
    code TEXT PRIMARY KEY,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    used_at INTEGER
  );
  CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  `,
  // v2: remember last activity even after the user logs out
  `ALTER TABLE users ADD COLUMN last_seen_at INTEGER;`,
  // v3: synced data — each deck/card/answer/setting as one JSON record; seq orders changes for pulling
  `
  CREATE TABLE records (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, id)
  );
  CREATE INDEX records_seq ON records(user_id, seq);
  CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
  INSERT INTO counters (name, value) VALUES ('seq', 0);
  `,
  // v4: shared cache of dictionary answers (found or not), so each word is fetched once for everyone
  `CREATE TABLE dict_cache (key TEXT PRIMARY KEY, data TEXT NOT NULL, fetched_at INTEGER NOT NULL, found INTEGER NOT NULL);`,
  // v5: which media files (pictures, recordings) each account uploaded; the files live in data/media
  `CREATE TABLE media (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    hash TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, hash)
  );`,
  // v6: devices subscribed to daily reminders (time "HH:MM" in their time zone)
  `CREATE TABLE push_subs (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    time TEXT NOT NULL,
    tz TEXT NOT NULL,
    last_day TEXT,
    created_at INTEGER NOT NULL
  );`,
  // v7: friends — a personal link code, pending requests, friendships (one row per direction) and privacy
  `CREATE TABLE friend_codes (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE
  );
  CREATE TABLE friend_requests (
    from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id)
  );
  CREATE INDEX friend_requests_to ON friend_requests(to_id);
  CREATE TABLE friends (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    since INTEGER NOT NULL,
    PRIMARY KEY (user_id, friend_id)
  );
  CREATE TABLE profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    hide_progress INTEGER NOT NULL DEFAULT 0,
    tz TEXT
  );`,
  // v8: rooms — the creator is the admin; people join through the room link; a simple chat
  `CREATE TABLE rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE room_members (
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, user_id)
  );
  CREATE INDEX room_members_user ON room_members(user_id);
  CREATE TABLE room_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX room_messages_room ON room_messages(room_id, id);`,
  // v9: shared decks in rooms; card changes are proposed and decided by a vote
  `CREATE TABLE room_decks (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    lang TEXT,
    kind TEXT,
    added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    rev INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX room_decks_room ON room_decks(room_id);
  CREATE TABLE room_cards (
    id TEXT PRIMARY KEY,
    deck_id TEXT NOT NULL REFERENCES room_decks(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    sort INTEGER NOT NULL
  );
  CREATE INDEX room_cards_deck ON room_cards(deck_id, sort);
  CREATE TABLE room_proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deck_id TEXT NOT NULL REFERENCES room_decks(id) ON DELETE CASCADE,
    author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    by_admin INTEGER NOT NULL DEFAULT 0,
    action TEXT NOT NULL,
    card_id TEXT,
    data TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  );
  CREATE INDEX room_proposals_deck ON room_proposals(deck_id, status);
  CREATE TABLE room_votes (
    proposal_id INTEGER NOT NULL REFERENCES room_proposals(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    yes INTEGER NOT NULL,
    PRIMARY KEY (proposal_id, user_id)
  );`,
  // v10: a shared deck can be open to chosen members only; leaving the room takes the access away
  `ALTER TABLE room_decks ADD COLUMN restricted INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE room_deck_access (
    deck_id TEXT NOT NULL REFERENCES room_decks(id) ON DELETE CASCADE,
    room_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (deck_id, user_id),
    FOREIGN KEY (room_id, user_id) REFERENCES room_members(room_id, user_id) ON DELETE CASCADE
  );
  CREATE INDEX room_deck_access_member ON room_deck_access(room_id, user_id);`,
  // v11: tests taken from a room's deck: one row per person with the best and the last result
  `CREATE TABLE room_results (
    deck_id TEXT NOT NULL REFERENCES room_decks(id) ON DELETE CASCADE,
    room_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    best_right INTEGER NOT NULL,
    best_total INTEGER NOT NULL,
    last_right INTEGER NOT NULL,
    last_total INTEGER NOT NULL,
    tries INTEGER NOT NULL DEFAULT 1,
    at INTEGER NOT NULL,
    PRIMARY KEY (deck_id, user_id),
    FOREIGN KEY (room_id, user_id) REFERENCES room_members(room_id, user_id) ON DELETE CASCADE
  );
  CREATE INDEX room_results_member ON room_results(room_id, user_id);`,
];

export type DB = DatabaseSync;

export function openDb(file: string): DB {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

export function migrate(db: DB) {
  const { user_version: v } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let i = v; i < MIGRATIONS.length; i++) {
    tx(db, () => {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
}

/** Runs fn inside a transaction; rolls back on any error. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
