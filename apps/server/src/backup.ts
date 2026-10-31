import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db.ts";

const NAME = /^kaytadan-(\d{4}-\d{2}-\d{2})\.db$/;
const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Makes today's copy of the database if it doesn't exist yet and removes copies beyond `keep`. */
export function backupNow(db: DB, dir: string, keep: number, now = Date.now()): string | null {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `kaytadan-${day(now)}.db`);
  let made: string | null = null;
  if (!fs.existsSync(file)) {
    // VACUUM INTO writes a consistent, compact copy even while the server is running
    db.prepare("VACUUM INTO ?").run(file);
    made = file;
  }
  const old = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(dir, f));
  return made;
}

/** Checks every hour; a copy is made once per day. (Media files in data/media are not copied — they are kept by hash and never change.) */
export function scheduleBackups(db: DB, dir: string, keep: number, log: (msg: string) => void) {
  const run = () => {
    try {
      const f = backupNow(db, dir, keep);
      if (f) log(`backup saved: ${f}`);
    } catch (e) {
      log(`backup failed: ${(e as Error).message}`);
    }
  };
  run();
  return setInterval(run, 3_600_000);
}
