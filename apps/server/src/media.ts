import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import type { DB } from "./db.ts";

// Pictures and recordings (e.g. from Anki decks). Files are named by their SHA-256, stored once on
// disk; each account keeps a list of the files it uploaded and can only read those.

export const MEDIA_MAX_BYTES = 5 * 1024 * 1024;
export const MEDIA_TYPES = new Set([
  "audio/mpeg", "audio/mp3", "audio/ogg", "audio/wav", "audio/x-wav", "audio/webm", "audio/mp4", "audio/aac", "audio/flac",
  "image/jpeg", "image/png", "image/gif", "image/webp",
]);
export const isHash = (h: string) => /^[0-9a-f]{64}$/.test(h);

export function makeMedia(db: DB, dir: string, quotaBytes: number) {
  fs.mkdirSync(dir, { recursive: true });
  const q = {
    has: db.prepare("SELECT type FROM media WHERE user_id = ? AND hash = ?"),
    used: db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM media WHERE user_id = ?"),
    add: db.prepare("INSERT OR IGNORE INTO media (user_id, hash, type, size, created_at) VALUES (?, ?, ?, ?, ?)"),
    rows: db.prepare("SELECT user_id, hash, created_at FROM media"),
    cards: db.prepare("SELECT user_id, data FROM records WHERE kind = 'card'"),
    drop: db.prepare("DELETE FROM media WHERE user_id = ? AND hash = ?"),
    anyRow: db.prepare("SELECT 1 FROM media WHERE hash = ? LIMIT 1"),
  };
  const file = (hash: string) => path.join(dir, hash);

  return {
    missing(userId: string, hashes: string[]): string[] {
      return [...new Set(hashes)].filter((h) => isHash(h) && !q.has.get(userId, h));
    },
    /** Stores a file after checking its hash, type and the account's quota. */
    put(userId: string, hash: string, type: string, body: Buffer, now: number): "ok" | "bad-hash" | "bad-type" | "quota" {
      if (!MEDIA_TYPES.has(type)) return "bad-type";
      if (createHash("sha256").update(body).digest("hex") !== hash) return "bad-hash";
      if (q.has.get(userId, hash)) return "ok";
      const used = (q.used.get(userId) as { n: number }).n;
      if (used + body.length > quotaBytes) return "quota";
      if (!fs.existsSync(file(hash))) {
        // write to a temporary name first, so a crash never leaves a half-written file under the real name
        const tmp = `${file(hash)}.${randomBytes(4).toString("hex")}.tmp`;
        fs.writeFileSync(tmp, body);
        fs.renameSync(tmp, file(hash));
      }
      q.add.run(userId, hash, type, body.length, now);
      return "ok";
    },
    /**
     * Daily cleanup. A file no live card of its account points to is forgotten after `graceMs`
     * (that frees the account's quota); files no account holds any more are deleted from disk.
     */
    collectGarbage(now: number, graceMs = 30 * 86_400_000): { forgotten: number; deleted: number } {
      const used = new Set<string>();
      for (const r of q.cards.all() as { user_id: string; data: string }[]) {
        const c = JSON.parse(r.data) as { deleted?: boolean; audioUrl?: string; image?: string };
        if (c.deleted) continue;
        for (const ref of [c.audioUrl, c.image]) if (ref?.startsWith("media:")) used.add(`${r.user_id}:${ref.slice(6)}`);
      }
      let forgotten = 0;
      for (const m of q.rows.all() as { user_id: string; hash: string; created_at: number }[]) {
        if (!used.has(`${m.user_id}:${m.hash}`) && now - m.created_at > graceMs) {
          q.drop.run(m.user_id, m.hash);
          forgotten++;
        }
      }
      let deleted = 0;
      for (const name of fs.readdirSync(dir)) {
        if (isHash(name) && !q.anyRow.get(name)) {
          fs.rmSync(path.join(dir, name), { force: true });
          deleted++;
        } else if (name.endsWith(".tmp")) fs.rmSync(path.join(dir, name), { force: true });
      }
      return { forgotten, deleted };
    },
    get(userId: string, hash: string): { type: string; path: string } | null {
      if (!isHash(hash)) return null;
      const row = q.has.get(userId, hash) as { type: string } | undefined;
      return row && fs.existsSync(file(hash)) ? { type: row.type, path: file(hash) } : null;
    },
  };
}
