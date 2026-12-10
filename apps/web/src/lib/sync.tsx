import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { isValidRecord, mergeRecord, recordTime, stableJson, type DocPart, type SettingRecord, type SyncChange, type SyncData, type SyncKind } from "@kaytadan/core";
import { db } from "./db";
import { removeDuplicateExamples } from "./seed";
import { clock } from "./clock";
import { uploadPendingMedia } from "./media";
import { api, ApiError } from "./api";
import { useAccount } from "./account";

// Device side of sync. Local writes stamp updatedAt; anything newer than the last upload is sent.
// The server answers with everything changed since our cursor, which we merge in with the same
// rules it uses — so every device ends up with the same data.

// pushedAt: resend everything newer than this (with a safety margin); syncedAt: the moment the last
// sync started — used to show the user how many edits are really still unsent.
const K = { cursor: "sync.cursor", pushedAt: "sync.pushedAt", syncedAt: "sync.syncedAt", user: "sync.user", userLogin: "sync.userLogin", lastAt: "sync.lastAt", rejected: "sync.rejected" };
const SETTINGS = ["prefs", "look"];
const BATCH = 500;
/** text of materials in one upload; the server takes up to 8 MB at once */
const BATCH_CHARS = 1_500_000;
const SAFETY_MS = 3000;

async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await db.kv.get(key))?.value as T | undefined;
}
const kvSet = (key: string, value: unknown) => db.kv.put({ key, value });

async function collect(since: number): Promise<SyncChange[]> {
  const [decks, cards, reviews, docs, parts] = await Promise.all([
    db.decks.where("updatedAt").above(since).toArray(),
    db.cards.where("updatedAt").above(since).toArray(),
    db.reviews.where("updatedAt").above(since).toArray(),
    db.docs.where("updatedAt").above(since).toArray(),
    db.parts.where("updatedAt").above(since).toArray(),
  ]);
  const settings: SyncChange[] = [];
  for (const id of SETTINGS) {
    const row = await db.kv.get(id);
    if (row && (row.updatedAt ?? 0) > since) settings.push({ kind: "setting", id, data: { id, value: row.value, updatedAt: row.updatedAt! } });
  }
  return [
    ...decks.map((d) => ({ kind: "deck" as const, id: d.id, data: d })),
    ...cards.map((c) => ({ kind: "card" as const, id: c.id, data: c })),
    ...reviews.map((r) => ({ kind: "review" as const, id: r.id, data: r })),
    ...settings,
    ...docs.map((d) => ({ kind: "doc" as const, id: d.id, data: d })),
    ...parts.map((p) => ({ kind: "part" as const, id: p.id, data: p })),
  ];
}

/** Uploads of at most BATCH records and BATCH_CHARS of text. */
function batches(all: SyncChange[]): SyncChange[][] {
  const out: SyncChange[][] = [];
  let cur: SyncChange[] = [], chars = 0;
  for (const ch of all) {
    const n = ch.kind === "part" ? (ch.data as DocPart).text.length : 0;
    if (cur.length >= BATCH || (cur.length && chars + n > BATCH_CHARS)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(ch);
    chars += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function apply(changes: SyncChange[]) {
  if (!changes.length) return;
  for (const ch of changes) clock.observe(recordTime(ch.kind, ch.data));
  await db.transaction("rw", [db.decks, db.cards, db.reviews, db.kv, db.docs, db.parts], async () => {
    for (const ch of changes) {
      if (!isValidRecord(ch.kind, ch.id, ch.data)) continue;
      if (ch.kind === "setting") {
        if (!SETTINGS.includes(ch.id)) continue;
        const row = await db.kv.get(ch.id);
        const local: SettingRecord | undefined = row ? { id: ch.id, value: row.value, updatedAt: row.updatedAt ?? 0 } : undefined;
        const merged = mergeRecord("setting", local, ch.data) as SettingRecord;
        if (stableJson(merged) !== stableJson(local)) await db.kv.put({ key: ch.id, value: merged.value, updatedAt: merged.updatedAt });
        continue;
      }
      const table = tableOf(ch.kind);
      const local = (await table.get(ch.id)) as SyncData | undefined;
      const merged = mergeRecord(ch.kind, local, ch.data);
      if (stableJson(merged) !== stableJson(local)) await table.put(merged as never);
    }
  });
}
const tableOf = (k: Exclude<SyncKind, "setting">) => ({ deck: db.decks, card: db.cards, review: db.reviews, doc: db.docs, part: db.parts })[k];

/** True only when the device holds exactly the example decks and cards it was born with, unchanged. */
async function onlyUntouchedExamples(): Promise<boolean> {
  const seedDecks = new Set((await kvGet<string[]>("seed.decks")) ?? []);
  const seedCards = new Set((await kvGet<string[]>("seed.cards")) ?? []);
  if (!seedCards.size || (await db.reviews.count()) > 0 || (await db.docs.count()) > 0) return false;
  const decks = await db.decks.toArray();
  if (decks.length !== seedDecks.size || !decks.every((d) => seedDecks.has(d.id) && d.updatedAt === d.createdAt && !d.deleted)) return false;
  const cards = await db.cards.toArray();
  return cards.length === seedCards.size && cards.every((c) => seedCards.has(c.id) && c.updatedAt === c.createdAt && !c.deleted);
}

interface SyncResult {
  changes: SyncChange[];
  cursor: number;
  more: boolean;
  userId: string;
  rejected: string[];
  reset: boolean;
}

/**
 * One full sync: upload local changes in batches, download until the server has nothing more.
 * Every answer must come from the expected account — if the user switched accounts meanwhile, stop.
 */
async function runSync(userId: string, retried = false): Promise<void> {
  const started = clock.now();
  const pushedAt = (await kvGet<number>(K.pushedAt)) ?? 0;
  let cursor = (await kvGet<number>(K.cursor)) ?? 0;
  const outgoing = batches(await collect(pushedAt));
  let rejected = 0;
  let i = 0;
  let more = true;
  while (i < outgoing.length || more) {
    const res = await api<SyncResult>("/api/sync", { body: { since: cursor, changes: outgoing[i] ?? [] } });
    if (res.userId !== userId) throw new Error("Аккаунт сменился во время синхронизации — повторите");
    if (res.reset && !retried) {
      // the server's database was restored from a backup: upload everything again and re-download
      await kvSet(K.pushedAt, 0);
      await kvSet(K.cursor, 0);
      return runSync(userId, true);
    }
    i++;
    rejected += res.rejected.length;
    await apply(res.changes);
    cursor = res.cursor;
    more = res.more;
    await kvSet(K.cursor, cursor);
  }
  // two devices may each have brought their own copy of the example decks
  await removeDuplicateExamples();
  // writes that finished just before we started may have slipped past collect(); resend them next time
  await kvSet(K.pushedAt, started - SAFETY_MS);
  await kvSet(K.syncedAt, clock.now());
  await kvSet(K.rejected, rejected);
  await kvSet(K.lastAt, Date.now());
}

export type SyncState = "off" | "idle" | "syncing" | "error" | "blocked";
interface SyncCtx {
  rejected: number;
  state: SyncState;
  error: string;
  lastAt: number | null;
  pending: number;
  syncNow: () => Promise<void>;
}
const Ctx = createContext<SyncCtx | null>(null);
export function useSync(): SyncCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSync outside SyncProvider");
  return v;
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const { user, server } = useAccount();
  const [state, setState] = useState<SyncState>("off");
  const [error, setError] = useState("");
  const running = useRef(false);
  const rejected = useLiveQuery(() => kvGet<number>(K.rejected), []) ?? 0;
  const lastAt = useLiveQuery(() => kvGet<number>(K.lastAt), []) ?? null;
  const pending =
    useLiveQuery(async () => {
      const p = (await kvGet<number>(K.syncedAt)) ?? (await kvGet<number>(K.pushedAt)) ?? 0;
      const counts = await Promise.all([
        db.decks.where("updatedAt").above(p).count(),
        db.cards.where("updatedAt").above(p).count(),
        db.reviews.where("updatedAt").above(p).count(),
        db.docs.where("updatedAt").above(p).count(),
        db.parts.where("updatedAt").above(p).count(),
      ]);
      let s = 0;
      for (const id of SETTINGS) if (((await db.kv.get(id))?.updatedAt ?? 0) > p) s++;
      return counts.reduce((a, b) => a + b, s);
    }, []) ?? 0;

  const syncNow = useCallback(async () => {
    if (!user || running.current) return;
    running.current = true;
    setState("syncing");
    try {
      // data on this device belongs to one account; switching accounts asks before replacing it
      const bound = await kvGet<string>(K.user);
      if (bound && bound !== user.id) {
        const was = (await kvGet<string>(K.userLogin)) ?? "другой аккаунт";
        const ok = confirm(`На этом устройстве данные аккаунта «${was}». Заменить их данными аккаунта «${user.login}»?`);
        if (!ok) {
          setState("blocked");
          setError(`Данные устройства принадлежат аккаунту «${was}»`);
          return;
        }
        await db.transaction("rw", [db.decks, db.cards, db.reviews, db.kv, db.media, db.docs, db.parts], async () => {
          await Promise.all([db.decks.clear(), db.cards.clear(), db.reviews.clear(), db.docs.clear(), db.parts.clear()]);
          // the previous account's files that never reached its server must not go to the new account
          await db.media.where("uploaded").equals(0).delete();
          // the previous account's settings must not overwrite the new account's
          const drop = [K.cursor, K.pushedAt, K.syncedAt, K.lastAt, K.rejected, "prefs", "look", "seed.decks", "seed.cards"];
          await Promise.all(drop.map((k) => db.kv.delete(k)));
        });
      }
      if (bound !== user.id) {
        // A new device that only has the untouched example decks shouldn't add them to an account
        // that already has data — drop them and just download the account.
        if (await onlyUntouchedExamples()) {
          const probe = await api<SyncResult>("/api/sync", { body: { since: 0, changes: [] } });
          if (probe.changes.length) {
            await db.transaction("rw", db.decks, db.cards, async () => {
              await Promise.all([db.decks.clear(), db.cards.clear()]);
            });
          }
        }
        // first sync for this account on this device: upload everything that's here
        await kvSet(K.user, user.id);
        await kvSet(K.userLogin, user.login);
        await kvSet(K.pushedAt, 0);
        await kvSet(K.syncedAt, 0);
        await kvSet(K.cursor, 0);
      }
      await runSync(user.id);
      // pictures and recordings go up after the cards; a failure here doesn't spoil the sync
      await uploadPendingMedia().catch(() => {});
      setState("idle");
      setError("");
    } catch (e) {
      setState("error");
      setError(e instanceof ApiError && e.status === 0 ? "Нет связи с сервером" : (e as Error).message);
    } finally {
      running.current = false;
    }
  }, [user]);

  // When: after signing in, every 30 s, when the app comes back to the foreground or online,
  // and a few seconds after local changes.
  useEffect(() => {
    if (!user || server !== "online") {
      setState("off");
      return;
    }
    syncNow();
    const t = window.setInterval(syncNow, 30_000);
    const wake = () => document.visibilityState === "visible" && syncNow();
    window.addEventListener("online", syncNow);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("online", syncNow);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [user, server, syncNow]);

  useEffect(() => {
    if (!user || !pending || state === "blocked") return;
    const t = window.setTimeout(syncNow, 2500);
    return () => window.clearTimeout(t);
  }, [pending, user, syncNow, state]);

  return <Ctx.Provider value={{ state: user ? state : "off", error, lastAt, pending, rejected, syncNow }}>{children}</Ctx.Provider>;
}
