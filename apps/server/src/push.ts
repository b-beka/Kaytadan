import fs from "node:fs";
import path from "node:path";
import webpush from "web-push";
import type { DB } from "./db.ts";

// Daily reminders: each device subscribes with a time and its time zone; once a minute the server
// checks whose time it is and, if that account hasn't answered a card today, sends a push.

export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
export type PushSend = (sub: PushSub, payload: string) => Promise<{ statusCode: number }>;

/** Local "YYYY-MM-DD" and "HH:MM" of a moment in a time zone. */
export function localParts(t: number, tz: string): { day: string; time: string } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
export const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export function makePush(db: DB, dataDir: string, subject: string, send?: PushSend) {
  // VAPID keys identify this server to browser push services; created once and kept in data/
  const keyFile = path.join(dataDir, "vapid.json");
  let keys: { publicKey: string; privateKey: string };
  if (fs.existsSync(keyFile)) keys = JSON.parse(fs.readFileSync(keyFile, "utf8"));
  else {
    keys = webpush.generateVAPIDKeys();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(keyFile, JSON.stringify(keys), { mode: 0o600 });
  }
  const deliver: PushSend =
    send ?? ((sub, payload) => webpush.sendNotification(sub, payload, { TTL: 3600, vapidDetails: { subject, ...keys } }));

  const q = {
    upsert: db.prepare(`INSERT INTO push_subs (endpoint, user_id, p256dh, auth, time, tz, last_day, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, time = excluded.time, tz = excluded.tz`),
    drop: db.prepare("DELETE FROM push_subs WHERE endpoint = ?"),
    dropMine: db.prepare("DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?"),
    all: db.prepare("SELECT endpoint, user_id, p256dh, auth, time, tz, last_day FROM push_subs"),
    mine: db.prepare("SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id = ?"),
    sent: db.prepare("UPDATE push_subs SET last_day = ? WHERE endpoint = ?"),
    lastReview: db.prepare("SELECT data FROM records WHERE user_id = ? AND kind = 'review' ORDER BY updated_at DESC LIMIT 20"),
  };
  type Row = { endpoint: string; user_id: string; p256dh: string; auth: string; time: string; tz: string; last_day: string | null };
  const subOf = (r: { endpoint: string; p256dh: string; auth: string }): PushSub => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } });

  async function sendTo(r: { endpoint: string; p256dh: string; auth: string }, msg: object): Promise<boolean> {
    try {
      await deliver(subOf(r), JSON.stringify(msg));
      return true;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) q.drop.run(r.endpoint); // the browser dropped this subscription
      return false;
    }
  }

  /** Did the account answer a card (not undone) on this local day? */
  function studiedOn(userId: string, day: string, tz: string): boolean {
    for (const row of q.lastReview.all(userId) as { data: string }[]) {
      const r = JSON.parse(row.data) as { at: number; deleted?: boolean };
      if (!r.deleted && localParts(r.at, tz).day === day) return true;
    }
    return false;
  }

  return {
    publicKey: keys.publicKey,
    subscribe(userId: string, sub: PushSub, time: string, tz: string, now: number) {
      q.upsert.run(sub.endpoint, userId, sub.keys.p256dh, sub.keys.auth, time, tz, now);
    },
    unsubscribe: (userId: string, endpoint: string) => q.dropMine.run(endpoint, userId),
    async test(userId: string): Promise<number> {
      let ok = 0;
      for (const r of q.mine.all(userId) as Row[]) if (await sendTo(r, { title: "Kaytadan", body: "Напоминания работают", url: "/?tab=study" })) ok++;
      return ok;
    },
    /** Runs once a minute. */
    async tick(now: number): Promise<number> {
      let sent = 0;
      for (const r of q.all.all() as Row[]) {
        const { day, time } = localParts(now, r.tz);
        if (time !== r.time || r.last_day === day) continue;
        q.sent.run(day, r.endpoint);
        if (studiedOn(r.user_id, day, r.tz)) continue;
        if (await sendTo(r, { title: "Пора повторить слова", body: "Пара минут — и цель на сегодня выполнена.", url: "/?tab=study" })) sent++;
      }
      return sent;
    },
  };
}
