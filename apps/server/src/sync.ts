import { mergeRecord, recordTime, stableJson, type SyncChange, type SyncData, type SyncKind } from "@kaytadan/core";
import { tx, type DB } from "./db.ts";

export const MAX_RECORDS_PER_USER = 200_000;
export const PULL_PAGE = 1000;
/** A download page also stops at about this many bytes of JSON. */
export const PULL_PAGE_BYTES = 2 * 1024 * 1024;

/** Server side of sync: merges incoming records and hands out everything changed after a cursor. */
export function makeSync(db: DB) {
  const q = {
    get: db.prepare("SELECT data FROM records WHERE user_id = ? AND kind = ? AND id = ?"),
    upsert: db.prepare(`INSERT INTO records (user_id, kind, id, data, updated_at, seq) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, kind, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, seq = excluded.seq`),
    nextSeq: db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'seq' RETURNING value"),
    head: db.prepare("SELECT value FROM counters WHERE name = 'seq'"),
    count: db.prepare("SELECT COUNT(*) AS n FROM records WHERE user_id = ?"),
    since: db.prepare("SELECT kind, id, data, seq FROM records WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?"),
  };

  return {
    /** The newest change number on the server. A device ahead of it talks to a database restored from a backup. */
    head: () => (q.head.get() as { value: number }).value,

    /** Merges each change with what the server has; stores and bumps seq only when the result differs. */
    push(userId: string, changes: SyncChange[]): number {
      return tx(db, () => {
        let stored = 0;
        let count = (q.count.get(userId) as { n: number }).n;
        for (const ch of changes) {
          const row = q.get.get(userId, ch.kind, ch.id) as { data: string } | undefined;
          const current = row ? (JSON.parse(row.data) as SyncData) : undefined;
          if (!current && ++count > MAX_RECORDS_PER_USER) throw new Error("quota");
          const merged = mergeRecord(ch.kind, current, ch.data);
          const json = stableJson(merged);
          if (row && json === stableJson(current)) continue;
          const seq = (q.nextSeq.get() as { value: number }).value;
          q.upsert.run(userId, ch.kind, ch.id, json, recordTime(ch.kind, merged), seq);
          stored++;
        }
        return stored;
      });
    },

    pull(userId: string, since: number) {
      const rows = q.since.all(userId, since, PULL_PAGE) as unknown as { kind: SyncKind; id: string; data: string; seq: number }[];
      const changes: SyncChange[] = [];
      let bytes = 0;
      let cursor = since;
      for (const r of rows) {
        bytes += r.data.length;
        if (changes.length && bytes > PULL_PAGE_BYTES) break;
        changes.push({ kind: r.kind, id: r.id, data: JSON.parse(r.data) as SyncData });
        cursor = r.seq;
      }
      return { changes, cursor, more: changes.length < rows.length || rows.length === PULL_PAGE };
    },
  };
}
