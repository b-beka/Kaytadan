import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp, COOKIE } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type DB } from "./db.ts";
import { backupNow } from "./backup.ts";
import { cleanCard, decide } from "./shared.ts";
import { makeCard, schedule, touchCard } from "@kaytadan/core";

type App = Awaited<ReturnType<typeof buildApp>>;
let app: App;
let db: DB;
let clock = Date.UTC(2026, 9, 30, 12);
const SETUP = "setup-code-for-tests";

async function make(env: Record<string, string> = {}) {
  db = openDb(":memory:");
  app = await buildApp(loadConfig({ WEB_DIR: "does-not-exist", ...env }), db, { now: () => clock, setupToken: SETUP });
}
beforeEach(() => make());
afterEach(async () => {
  await app.close();
  db.close();
});

const post = (url: string, payload?: object, cookie?: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload, headers: { ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}), ...headers } });
const get = (url: string, cookie?: string) => app.inject({ method: "GET", url, headers: cookie ? { cookie: `${COOKIE}=${cookie}` } : {} });
const sessionOf = (res: { cookies: { name: string; value: string }[] }) => res.cookies.find((c) => c.name === COOKIE)?.value ?? "";

async function admin() {
  const res = await post("/api/auth/register", { login: "aigerim", password: "correct-horse", setup: SETUP });
  return sessionOf(res);
}
async function invite(adminCookie: string) {
  return (await post("/api/admin/invites", undefined, adminCookie)).json().code as string;
}

describe("registration", () => {
  it("first user becomes admin without an invite", async () => {
    expect((await get("/api/auth/status")).json()).toEqual({ registration: "first" });
    const noCode = await post("/api/auth/register", { login: "intruder", password: "correct-horse" });
    const wrongCode = await post("/api/auth/register", { login: "intruder", password: "correct-horse", setup: "guess" });
    expect([noCode.statusCode, wrongCode.statusCode]).toEqual([403, 403]);
    const res = await post("/api/auth/register", { login: "aigerim", password: "correct-horse", setup: SETUP });
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({ login: "aigerim", isAdmin: true });
    const c = res.cookies.find((x) => x.name === COOKIE)!;
    expect([c.httpOnly, c.sameSite]).toEqual([true, "Strict"]);
    expect((await get("/api/auth/status")).json()).toEqual({ registration: "invite" });
  });

  it("then requires a valid single-use invite", async () => {
    const a = await admin();
    expect((await post("/api/auth/register", { login: "bek", password: "password1" })).statusCode).toBe(403);
    expect((await post("/api/auth/register", { login: "bek", password: "password1", invite: "AAAAA-BBBBB" })).json().error).toMatch(/не найден/);
    const code = await invite(a);
    const ok = await post("/api/auth/register", { login: "bek", password: "password1", invite: code.toLowerCase() });
    expect([ok.statusCode, ok.json().user.isAdmin]).toEqual([201, false]);
    const again = await post("/api/auth/register", { login: "dana", password: "password1", invite: code });
    expect(again.json().error).toMatch(/уже использован/);
  });

  it("rejects expired invites, taken logins (any case) and weak input", async () => {
    const a = await admin();
    const code = await invite(a);
    clock += 8 * 86_400_000;
    expect((await post("/api/auth/register", { login: "bek", password: "password1", invite: code })).json().error).toMatch(/истёк/);
    const code2 = await invite(a);
    expect((await post("/api/auth/register", { login: "AIGERIM", password: "password1", invite: code2 })).statusCode).toBe(409);
    for (const bad of [{ login: "ab", password: "password1" }, { login: "bad name", password: "password1" }, { login: "bek", password: "short" }, { login: "bek", password: "password1", extra: 1 }]) {
      expect((await post("/api/auth/register", { ...bad, invite: code2 })).statusCode).toBe(400);
    }
  });

  it("open registration needs no invite", async () => {
    await app.close();
    db.close();
    await make({ OPEN_REGISTRATION: "true" });
    await admin();
    expect((await post("/api/auth/register", { login: "bek", password: "password1" })).statusCode).toBe(201);
  });
});

describe("login and sessions", () => {
  it("logs in, keeps the session, logs out", async () => {
    await admin();
    const bad = await post("/api/auth/login", { login: "aigerim", password: "wrong-password" });
    const missing = await post("/api/auth/login", { login: "nobody", password: "wrong-password" });
    expect([bad.statusCode, missing.statusCode]).toEqual([401, 401]);
    expect(bad.json().error).toBe(missing.json().error); // does not reveal whether a login exists
    const ok = await post("/api/auth/login", { login: "Aigerim", password: "correct-horse" });
    const s = sessionOf(ok);
    expect((await get("/api/me", s)).json().user.login).toBe("aigerim");
    expect((await app.inject({ url: "/api/me", headers: { authorization: `Bearer ${s}` } })).json().user.login).toBe("aigerim");
    await post("/api/auth/logout", undefined, s);
    expect((await get("/api/me", s)).json().user).toBeNull();
  });

  it("locks a login after 5 wrong passwords for 15 minutes", async () => {
    await admin();
    for (let i = 0; i < 5; i++) await post("/api/auth/login", { login: "aigerim", password: "nope-nope" });
    const locked = await post("/api/auth/login", { login: "aigerim", password: "correct-horse" });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toMatch(/15 мин/);
    clock += 16 * 60_000;
    expect((await post("/api/auth/login", { login: "aigerim", password: "correct-horse" })).statusCode).toBe(200);
  });

  it("expires sessions and stores only token hashes", async () => {
    const s = await admin();
    const row = db.prepare("SELECT token_hash FROM sessions").get() as { token_hash: string };
    expect(row.token_hash).not.toBe(s);
    expect(row.token_hash).toHaveLength(64);
    clock += 91 * 86_400_000;
    expect((await get("/api/me", s)).json().user).toBeNull();
  });

  it("changing the password ends other sessions", async () => {
    const s1 = await admin();
    const s2 = sessionOf(await post("/api/auth/login", { login: "aigerim", password: "correct-horse" }));
    expect((await post("/api/auth/password", { current: "wrong", next: "new-password" }, s1)).statusCode).toBe(400);
    expect((await post("/api/auth/password", { current: "correct-horse", next: "new-password" }, s1)).statusCode).toBe(200);
    expect((await get("/api/me", s1)).json().user).not.toBeNull();
    expect((await get("/api/me", s2)).json().user).toBeNull();
    expect((await post("/api/auth/login", { login: "aigerim", password: "new-password" })).statusCode).toBe(200);
  });
});

describe("protection", () => {
  it("rejects cross-site POSTs and non-JSON bodies", async () => {
    const s = await admin();
    const cross = await post("/api/admin/invites", undefined, s, { origin: "https://evil.example" });
    expect(cross.statusCode).toBe(403);
    const sameDefaultPort = await post("/api/admin/invites", undefined, s, { origin: "http://localhost" });
    expect(sameDefaultPort.statusCode).toBe(200); // Host "localhost:80" and Origin "http://localhost" are the same site
    const otherPort = await post("/api/admin/invites", undefined, s, { origin: "http://localhost:5174" });
    expect(otherPort.statusCode).toBe(403);
    const form = await app.inject({
      method: "POST", url: "/api/auth/login", payload: "login=a&password=b",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(form.statusCode).toBe(415);
  });

  it("allows same-origin and configured public origin", async () => {
    await app.close();
    db.close();
    await make({ PUBLIC_URL: "https://kaytadan.example.ts.net" });
    const s = await admin();
    expect((await post("/api/admin/invites", undefined, s, { origin: "https://kaytadan.example.ts.net" })).statusCode).toBe(200);
    expect((await post("/api/admin/invites", undefined, s, { origin: "http://localhost" })).statusCode).toBe(200);
  });

  it("allows the site address from WEB_ORIGINS (Vercel proxy)", async () => {
    await app.close();
    db.close();
    await make({ WEB_ORIGINS: "https://kaytadan.vercel.app/, not a url" });
    const s = await admin();
    expect((await post("/api/admin/invites", undefined, s, { origin: "https://kaytadan.vercel.app" })).statusCode).toBe(200);
    expect((await post("/api/admin/invites", undefined, s, { origin: "https://other.vercel.app" })).statusCode).toBe(403);
    // the invite link leads to the site the admin used
    expect((await post("/api/admin/invites", undefined, s, { origin: "https://kaytadan.vercel.app" })).json().url).toMatch(/^https:\/\/kaytadan\.vercel\.app\/#invite=/);
  });

  it("admin endpoints are closed to regular users and guests", async () => {
    const a = await admin();
    const code = await invite(a);
    const u = sessionOf(await post("/api/auth/register", { login: "bek", password: "password1", invite: code }));
    expect((await get("/api/admin/users", u)).statusCode).toBe(403);
    expect((await get("/api/admin/users")).statusCode).toBe(401);
    expect((await post("/api/admin/invites", undefined, u)).statusCode).toBe(403);
  });

  it("sends security headers and hides internals", async () => {
    const res = await get("/api/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await get("/api/nothing")).json()).toEqual({ error: "Не найдено" });
  });
});

describe("review fixes", () => {
  it("simultaneous registrations can't skip the invite while the server is empty", async () => {
    const attempts = await Promise.all(
      ["aa1", "aa2", "aa3", "aa4", "aa5"].map((login) => post("/api/auth/register", { login, password: "password1", setup: SETUP })),
    );
    expect(attempts.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n).toBe(1);
  });

  it("a stranger's wrong passwords don't lock the owner out", async () => {
    await admin();
    const from = (ip: string) => ({ "x-forwarded-for": ip });
    for (let i = 0; i < 5; i++) await post("/api/auth/login", { login: "aigerim", password: "nope-nope" }, undefined, from("203.0.113.9"));
    expect((await post("/api/auth/login", { login: "aigerim", password: "correct-horse" }, undefined, from("203.0.113.9"))).statusCode).toBe(429);
    expect((await post("/api/auth/login", { login: "aigerim", password: "correct-horse" }, undefined, from("198.51.100.4"))).statusCode).toBe(200);
  });

  it("answers only to its own host names (DNS rebinding)", async () => {
    const res = await app.inject({ url: "/api/health", headers: { host: "attacker.example" } });
    expect(res.statusCode).toBe(421);
    expect((await app.inject({ url: "/api/health", headers: { host: "127.0.0.1:3000" } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/health", headers: { host: "192.168.1.20:3000" } })).statusCode).toBe(200);
  });

  it("changing the password cancels unused reset links", async () => {
    const a = await admin();
    const id = (await get("/api/me", a)).json().user.id;
    const token = new URL((await post(`/api/admin/users/${id}/reset-link`, undefined, a)).json().url).hash.replace("#reset=", "");
    await post("/api/auth/password", { current: "correct-horse", next: "new-password" }, a);
    expect((await post("/api/auth/reset", { token, password: "hijacked-pw" })).statusCode).toBe(400);
  });

  it("links keep secrets after # so they never reach server logs", async () => {
    const a = await admin();
    expect((await post("/api/admin/invites", undefined, a)).json().url).toMatch(/\/#invite=[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  });

  it("marks the cookie Secure for the public https address", async () => {
    await app.close();
    db.close();
    await make({ PUBLIC_URL: "https://kaytadan.example.ts.net" });
    const res = await app.inject({
      method: "POST", url: "/api/auth/register",
      payload: { login: "aigerim", password: "correct-horse", setup: SETUP },
      headers: { host: "kaytadan.example.ts.net" },
    });
    expect(res.cookies.find((c) => c.name === COOKIE)?.secure).toBe(true);
  });
});

describe("members' progress for the administrator", () => {
  const DAY = 86_400_000;
  const sync = (cookie: string, changes: object[]) =>
    app.inject({ method: "POST", url: "/api/sync", payload: { since: 0, changes }, headers: { cookie: `${COOKIE}=${cookie}` } });
  async function setUp() {
    const a = await admin();
    const b = sessionOf(await post("/api/auth/register", { login: "bek", password: "password1", invite: await invite(a) }));
    const deck = (id: string, name: string, extra = {}) => ({ kind: "deck", id, data: { id, name, createdAt: clock, updatedAt: clock, ...extra } });
    const card = (id: string, deckId: string, extra = {}) =>
      ({ kind: "card", id, data: { ...makeCard(deckId, { word: `секрет-${id}`, translation: "x" }, clock), id, ...extra } });
    const review = (id: string, at: number, grade: number) =>
      ({ kind: "review", id, data: { id, cardId: "c1", deckId: "d1", grade, at, interval: 1, ease: 2.5, state: "rev", updatedAt: at } });
    const res = await sync(b, [
      deck("d1", "Биология", { exam: "2026-12-20" }), deck("d2", "Старое", { archived: true }), deck("d3", "Удалённая", { deleted: true }),
      card("c1", "d1", { state: "rev", interval: 30 }), card("c2", "d1", { state: "rev", interval: 3 }), card("c3", "d1"), card("c4", "d3"), card("c5", "d1", { deleted: true }),
      review("r1", clock - 1000, 2), review("r2", clock - DAY, 0), review("r3", clock - 40 * DAY, 2),
    ]);
    expect(res.json().rejected).toEqual([]);
    return { a, b };
  }

  it("only the administrator can look", async () => {
    const { a, b } = await setUp();
    const id = (await get("/api/me", b)).json().user.id as string;
    expect((await get("/api/admin/people")).statusCode).toBe(401);
    expect((await get("/api/admin/people", b)).statusCode).toBe(403);
    expect((await get(`/api/admin/people/${id}`, b)).statusCode).toBe(403);
    expect((await get("/api/admin/people/nobody", a)).statusCode).toBe(404);
  });

  it("lists everyone with numbers, also those who hide from friends", async () => {
    const { a, b } = await setUp();
    await post("/api/friends/profile", { hidden: true }, b);
    const { people } = (await get("/api/admin/people", a)).json();
    expect(people).toHaveLength(2);
    expect(people.find((p: { login: string }) => p.login === "bek")).toMatchObject({
      isAdmin: false, hidden: true, devices: 1, topics: 2, cards: 3, stats: { learned: 2, reviews7: 2, correct7: 1, streak: 2 },
    });
    expect(people.find((p: { login: string }) => p.login === "aigerim")).toMatchObject({ isAdmin: true, topics: 0, cards: 0, stats: { learned: 0, lastAt: null } });
  });

  it("shows one person in detail, without the text of cards or exam dates", async () => {
    const { a, b } = await setUp();
    const id = (await get("/api/me", b)).json().user.id as string;
    const res = await get(`/api/admin/people/${id}`, a);
    const p = res.json();
    expect(p).toMatchObject({ reviews: 3, activeDays: 3, materials: 0, friends: 0, rooms: [], stages: { fresh: 1, learning: 0, young: 1, strong: 1, total: 3 }, memory: { answers: 2, percent: null } });
    expect(p.topicList).toEqual([
      { id: "d1", name: "Биология", archived: false, cards: 3, learned: 2 },
      { id: "d2", name: "Старое", archived: true, cards: 0, learned: 0 },
    ]);
    expect(p.days).toHaveLength(14);
    expect(p.days.slice(-2).map((d: { n: number }) => d.n)).toEqual([1, 1]);
    expect(res.body).not.toMatch(/секрет|2026-12-20|password|hash/);
  });
});

describe("admin tools", () => {
  it("reset link works once, ends sessions and logs in", async () => {
    const a = await admin();
    const code = await invite(a);
    const u = sessionOf(await post("/api/auth/register", { login: "bek", password: "password1", invite: code }));
    const id = (await get("/api/admin/users", a)).json().users.find((x: { login: string }) => x.login === "bek").id;
    const { url } = (await post(`/api/admin/users/${id}/reset-link`, undefined, a)).json();
    const token = new URL(url).hash.replace("#reset=", "");
    const done = await post("/api/auth/reset", { token, password: "brand-new-1" });
    expect([done.statusCode, done.json().user.login]).toEqual([200, "bek"]);
    expect((await get("/api/me", u)).json().user).toBeNull();
    expect((await post("/api/auth/reset", { token, password: "another-one" })).statusCode).toBe(400);
    expect((await post("/api/auth/login", { login: "bek", password: "brand-new-1" })).statusCode).toBe(200);
  });

  it("reset links expire after 12 hours", async () => {
    const a = await admin();
    const id = (await get("/api/admin/users", a)).json().users[0].id;
    const token = new URL((await post(`/api/admin/users/${id}/reset-link`, undefined, a)).json().url).hash.replace("#reset=", "");
    clock += 13 * 3_600_000;
    expect((await post("/api/auth/reset", { token, password: "brand-new-1" })).statusCode).toBe(400);
  });

  it("remembers when a user was last seen, even after logout", async () => {
    const a = await admin();
    const code = await invite(a);
    const u = sessionOf(await post("/api/auth/register", { login: "bek", password: "password1", invite: code }));
    await post("/api/auth/logout", undefined, u);
    const bek = (await get("/api/admin/users", a)).json().users.find((x: { login: string }) => x.login === "bek");
    expect(bek.lastSeen).toBe(clock);
  });

  it("lists and revokes invites, deletes users but not yourself", async () => {
    const a = await admin();
    const code = await invite(a);
    expect((await get("/api/admin/invites", a)).json().invites[0].code).toBe(code);
    expect((await app.inject({ method: "DELETE", url: `/api/admin/invites/${code}`, headers: { cookie: `${COOKIE}=${a}` } })).statusCode).toBe(200);
    expect((await post("/api/auth/register", { login: "bek", password: "password1", invite: code })).statusCode).toBe(403);
    const me = (await get("/api/me", a)).json().user.id;
    expect((await app.inject({ method: "DELETE", url: `/api/admin/users/${me}`, headers: { cookie: `${COOKIE}=${a}` } })).statusCode).toBe(400);
  });
});

describe("backups", () => {
  it("writes one copy per day and keeps the newest ones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kt-backup-"));
    try {
      const file = await import("node:sqlite").then(({ DatabaseSync }) => {
        const f = path.join(dir, "live.db");
        const live = new DatabaseSync(f);
        live.exec("CREATE TABLE t (x); INSERT INTO t VALUES (1);");
        return { live, f };
      });
      const bdir = path.join(dir, "b");
      for (let d = 1; d <= 4; d++) backupNow(file.live, bdir, 3, Date.UTC(2026, 9, d));
      expect(backupNow(file.live, bdir, 3, Date.UTC(2026, 9, 4))).toBeNull(); // same day: no second copy
      expect(fs.readdirSync(bdir).sort()).toEqual(["kaytadan-2026-10-02.db", "kaytadan-2026-10-03.db", "kaytadan-2026-10-04.db"]);
      file.live.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sync", () => {
  const T = Date.UTC(2026, 9, 30, 12);
  const deck = { id: "d1", name: "English", createdAt: T, updatedAt: T };
  const card = () => ({ ...makeCard("d1", { word: "cat", translation: "кот" }, T), id: "c1" });
  const syncReq = (cookie: string, since: number, changes: object[]) =>
    app.inject({ method: "POST", url: "/api/sync", payload: { since, changes }, headers: { cookie: `${COOKIE}=${cookie}` } });

  it("needs an account", async () => {
    expect((await app.inject({ method: "POST", url: "/api/sync", payload: { since: 0, changes: [] } })).statusCode).toBe(401);
  });

  it("first device uploads, second device downloads; nothing repeats", async () => {
    const a = await admin();
    const up = (await syncReq(a, 0, [{ kind: "deck", id: "d1", data: deck }, { kind: "card", id: "c1", data: card() }])).json();
    expect(up.changes.map((c: { kind: string }) => c.kind).sort()).toEqual(["card", "deck"]);
    const fresh = (await syncReq(a, 0, [])).json();
    expect(fresh.changes).toHaveLength(2);
    expect((await syncReq(a, fresh.cursor, [])).json().changes).toEqual([]);
    // sending the same data again changes nothing on the server
    expect((await syncReq(a, fresh.cursor, [{ kind: "deck", id: "d1", data: deck }])).json().changes).toEqual([]);
  });

  it("merges an edit on one device with an answer on another", async () => {
    const a = await admin();
    const base = card();
    const { cursor } = (await syncReq(a, 0, [{ kind: "card", id: "c1", data: base }])).json();
    const edited = touchCard({ ...base, translation: "кошка" }, ["content"], T + 10);
    const answered = touchCard({ ...base, ...schedule(base, 3, T + 20) }, ["srs"], T + 20);
    await syncReq(a, cursor, [{ kind: "card", id: "c1", data: edited }]);
    const res = (await syncReq(a, cursor, [{ kind: "card", id: "c1", data: answered }])).json();
    const merged = res.changes.find((c: { id: string }) => c.id === "c1").data;
    expect([merged.translation, merged.state, merged.interval]).toEqual(["кошка", "rev", 4]);
  });

  it("keeps users apart and drops data with the account", async () => {
    const a = await admin();
    await syncReq(a, 0, [{ kind: "deck", id: "d1", data: deck }]);
    const code = await invite(a);
    const b = sessionOf(await post("/api/auth/register", { login: "bek", password: "password1", invite: code }));
    expect((await syncReq(b, 0, [])).json().changes).toEqual([]);
    const bekId = (await get("/api/me", b)).json().user.id;
    await syncReq(b, 0, [{ kind: "deck", id: "d9", data: { ...deck, id: "d9" } }]);
    await app.inject({ method: "DELETE", url: `/api/admin/users/${bekId}`, headers: { cookie: `${COOKIE}=${a}` } });
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE user_id = ?").get(bekId) as { n: number }).n).toBe(0);
  });

  it("skips malformed or oversized records but keeps the good ones", async () => {
    const a = await admin();
    const res = (await syncReq(a, 0, [
      { kind: "card", id: "c1", data: { ...card(), state: "?" } },
      { kind: "card", id: "zz", data: card() },
      { kind: "card", id: "c1", data: { ...card(), note: "x".repeat(20_000) } },
      { kind: "deck", id: "d1", data: deck },
    ])).json();
    expect(res.rejected).toEqual(["card:c1", "card:zz", "card:c1"]);
    expect(res.changes.map((c: { id: string }) => c.id)).toEqual(["d1"]);
    expect((await syncReq(a, 0, [{ kind: "virus", id: "x", data: {} }])).statusCode).toBe(400); // unknown kind: schema error
  });

  it("tells the device its account and resets a cursor from the future", async () => {
    const a = await admin();
    await syncReq(a, 0, [{ kind: "deck", id: "d1", data: deck }]);
    const me = (await get("/api/me", a)).json().user.id;
    const res = (await syncReq(a, 999_999, [])).json();
    expect([res.userId, res.reset, res.changes.length]).toEqual([me, true, 1]);
  });

  it("limits download pages by size", async () => {
    const a = await admin();
    const big = (i: number) => ({ kind: "card", id: `c${i}`, data: { ...card(), id: `c${i}`, note: "x".repeat(15_000) } });
    for (let i = 0; i < 200; i += 50) await syncReq(a, 0, Array.from({ length: 50 }, (_, j) => big(i + j)));
    const p1 = (await syncReq(a, 0, [])).json();
    expect(p1.more).toBe(true);
    expect(p1.changes.length).toBeLessThan(200);
    expect(JSON.stringify(p1.changes).length).toBeLessThan(2.2 * 1024 * 1024);
  });

  it("pages large downloads", async () => {
    const a = await admin();
    const decks = Array.from({ length: 1200 }, (_, i) => ({ kind: "deck", id: `d${i}`, data: { ...deck, id: `d${i}`, name: `D${i}` } }));
    for (let i = 0; i < decks.length; i += 500) await syncReq(a, 0, decks.slice(i, i + 500));
    const p1 = (await syncReq(a, 0, [])).json();
    expect([p1.changes.length, p1.more]).toEqual([1000, true]);
    const p2 = (await syncReq(a, p1.cursor, [])).json();
    expect([p2.changes.length, p2.more]).toEqual([200, false]);
  });
});

describe("site", () => {
  it("serves files added after start (rebuilds) and 404s missing ones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kt-web-"));
    try {
      fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>Kaytadan</title>");
      fs.mkdirSync(path.join(dir, "assets"));
      await app.close();
      db.close();
      await make({ WEB_DIR: dir });
      // a rebuild while the server runs adds a new hashed file
      fs.writeFileSync(path.join(dir, "assets", "index-NEW.js"), "console.log(1)");
      const js = await app.inject({ url: "/assets/index-NEW.js" });
      expect([js.statusCode, js.headers["content-type"]]).toEqual([200, "application/javascript; charset=utf-8"]);
      expect(js.headers["cache-control"]).toContain("immutable");
      expect((await app.inject({ url: "/assets/gone.js" })).statusCode).toBe(404);
      const page = await app.inject({ url: "/decks" });
      expect([page.statusCode, page.headers["content-type"]?.toString().startsWith("text/html")]).toEqual([200, true]);
      expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
      // traversal attempts never leave the site folder: at most they get the app page
      for (const url of ["/../../etc/passwd", "/assets/..%2f..%2findex.html%2f..%2f..%2fserver.test.ts", "/%2e%2e/%2e%2e/package.json"]) {
        const r = await app.inject({ url });
        expect(r.body.includes("<title>Kaytadan</title>") || r.statusCode >= 400).toBe(true);
        expect(r.body).not.toContain("vitest");
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dictionaries", () => {
  const FD = [{
    word: "serendipity", phonetic: "/ˌsɛ.ɹən.ˈdɪ.pɪ.ti/",
    phonetics: [{ text: "/x/", audio: "https://api.dictionaryapi.dev/media/pronunciations/en/serendipity-us.mp3" }],
    meanings: [{ partOfSpeech: "noun", definitions: [{ definition: "An unexpected fortunate discovery.", example: "Meeting her was serendipity." }] }],
  }];
  const WK = { kk: [{ partOfSpeech: "Interjection", definitions: [{ definition: '<a href="/wiki/hello">hello</a>' }] }] };
  let calls: string[] = [];
  const fakeFetch = (async (url: string | URL) => {
    const u = String(url);
    calls.push(u);
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json" } });
    if (u.includes("dictionaryapi.dev")) return u.endsWith("/serendipity") ? json(FD) : json({ title: "No Definitions Found" }, 404);
    if (u.includes("wiktionary.org")) return u.includes(encodeURIComponent("сәлем")) ? json(WK) : json({}, 404);
    if (u.includes("/api/generate")) {
      return json({ response: JSON.stringify({ translation: "журнал", typo: "", translationOk: false, betterTranslation: "журнал", falseFriend: "Ложный друг: не «магазин»" }) });
    }
    throw new Error("offline");
  }) as typeof fetch;

  async function withFetch(env: Record<string, string> = {}) {
    await app.close();
    db.close();
    db = openDb(":memory:");
    calls = [];
    app = await buildApp(loadConfig({ WEB_DIR: "does-not-exist", ...env }), db, { now: () => clock, setupToken: SETUP, fetch: fakeFetch });
  }
  const lookup = (s: string, qs: string) => app.inject({ url: `/api/dict?${qs}`, headers: { cookie: `${COOKIE}=${s}` } });

  it("combines sources, maps part of speech and caches for everyone", async () => {
    await withFetch();
    const a = await admin();
    const r = (await lookup(a, "word=serendipity&lang=en")).json();
    expect([r.ipa, r.pos, r.example, r.audioUrl?.endsWith("-us.mp3"), r.meaning]).toEqual(["/ˌsɛ.ɹən.ˈdɪ.pɪ.ti/", "сущ.", "Meeting her was serendipity.", true, "An unexpected fortunate discovery."]);
    expect(r.sources).toEqual(["Free Dictionary"]);
    expect(r.failed).toEqual([]);
    const before = calls.length;
    await lookup(a, "word=serendipity&lang=en");
    expect(calls.length).toBe(before); // cached for everyone
  });

  it("reports outages instead of caching them, and pauses a failing AI", async () => {
    await withFetch({ OLLAMA_MODEL: "qwen2.5:3b" });
    const a = await admin();
    const down = (async (url: string | URL) => {
      calls.push(String(url));
      throw new Error("connection refused");
    }) as typeof fetch;
    await app.close();
    db.close();
    db = openDb(":memory:");
    app = await buildApp(loadConfig({ WEB_DIR: "does-not-exist", OLLAMA_MODEL: "qwen2.5:3b" }), db, { now: () => clock, setupToken: SETUP, fetch: down });
    const s = await admin();
    const r = (await lookup(s, "word=cat&lang=en")).json();
    expect(r.failed).toEqual(["Free Dictionary", "Wiktionary", "ИИ"]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM dict_cache").get() as { n: number }).n).toBe(0);
    calls = [];
    await lookup(s, "word=dog&lang=en");
    expect(calls.some((u) => u.includes("/api/generate"))).toBe(false); // AI paused after the failure
    void a;
  });

  it("uses Wiktionary for other languages and strips HTML", async () => {
    await withFetch();
    const a = await admin();
    const r = (await lookup(a, `word=${encodeURIComponent("сәлем")}&lang=kk`)).json();
    expect([r.pos, r.meaning, r.ipa]).toEqual(["межд.", "hello", undefined]);
    expect(calls.some((u) => u.includes("dictionaryapi.dev"))).toBe(false);
  });

  it("asks the local AI only when a model is configured", async () => {
    await withFetch();
    const a = await admin();
    expect((await app.inject({ url: "/api/dict/status", headers: { cookie: `${COOKIE}=${a}` } })).json().ai).toBe(false);
    await lookup(a, "word=magazine&lang=en&tr=" + encodeURIComponent("магазин"));
    expect(calls.some((u) => u.includes("/api/generate"))).toBe(false);
    await withFetch({ OLLAMA_MODEL: "qwen2.5:3b" });
    const b = await admin();
    const r = (await lookup(b, "word=magazine&lang=en&tr=" + encodeURIComponent("магазин"))).json();
    expect([r.translation, r.translationFix, r.falseFriend, r.typo]).toEqual(["журнал", "журнал", "Ложный друг: не «магазин»", undefined]);
  });

  it("needs an account, validates input and survives network errors", async () => {
    await withFetch();
    expect((await app.inject({ url: "/api/dict?word=cat&lang=en" })).statusCode).toBe(401);
    const a = await admin();
    expect((await lookup(a, "word=cat&lang=english")).statusCode).toBe(400);
    expect((await lookup(a, "word=" + "x".repeat(101) + "&lang=en")).statusCode).toBe(400);
    const r = await lookup(a, "word=unknownword&lang=en");
    expect([r.statusCode, r.json().sources]).toEqual([200, []]);
  });
});

describe("media", () => {
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  let dir = "";
  async function withMedia(env: Record<string, string> = {}) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kt-media-"));
    await app.close();
    db.close();
    await make({ MEDIA_DIR: dir, ...env });
  }
  const put = (s: string, hash: string, body: Buffer, type = "image/png") =>
    app.inject({ method: "PUT", url: `/api/media/${hash}`, payload: body, headers: { cookie: `${COOKIE}=${s}`, "content-type": type } });
  const getMedia = (s: string, hash: string) => app.inject({ url: `/api/media/${hash}`, headers: { cookie: `${COOKIE}=${s}` } });

  it("uploads once, serves it back safely, and reports what is missing", async () => {
    await withMedia();
    const a = await admin();
    const h = sha(png);
    expect((await post("/api/media/missing", { hashes: [h, h] }, a)).json().missing).toEqual([h]);
    expect((await put(a, h, png)).statusCode).toBe(200);
    expect((await put(a, h, png)).statusCode).toBe(200); // repeat is fine
    expect((await post("/api/media/missing", { hashes: [h] }, a)).json().missing).toEqual([]);
    const res = await getMedia(a, h);
    expect([res.statusCode, res.headers["content-type"], res.rawPayload.equals(png)]).toEqual([200, "image/png", true]);
    expect(res.headers["content-security-policy"]).toContain("sandbox");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("checks the hash, the type and the quota", async () => {
    await withMedia({ MEDIA_QUOTA_MB: "0.00001" }); // ~10 bytes
    const a = await admin();
    expect((await put(a, sha(Buffer.from("other")), png)).statusCode).toBe(400);
    const svg = Buffer.from("<svg onload=alert(1)>");
    expect((await put(a, sha(svg), svg, "image/svg+xml")).statusCode).toBe(415);
    const html = Buffer.from("<script>");
    expect((await put(a, sha(html), html, "text/html")).statusCode).toBe(415);
    const big = Buffer.alloc(64, 1);
    expect((await put(a, sha(big), big)).statusCode).toBe(413);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("other accounts can't read your files without uploading them", async () => {
    await withMedia();
    const a = await admin();
    const h = sha(png);
    await put(a, h, png);
    const code = await invite(a);
    const b = sessionOf(await post("/api/auth/register", { login: "bek", password: "password1", invite: code }));
    expect((await getMedia(b, h)).statusCode).toBe(404);
    expect((await getMedia(b, "../../etc/passwd")).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/media/${h}` })).statusCode).toBe(401);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("media cleanup", () => {
  it("frees unused files after the grace period and removes files of deleted accounts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kt-gc-"));
    await app.close();
    db.close();
    await make({ MEDIA_DIR: dir });
    const a = await admin();
    const used = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]), unused = Buffer.from([0x89, 0x50, 0x4e, 0x47, 8]);
    const h = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    for (const b of [used, unused]) await app.inject({ method: "PUT", url: `/api/media/${h(b)}`, payload: b, headers: { cookie: `${COOKIE}=${a}`, "content-type": "image/png" } });
    const card = { ...makeCard("d1", { word: "cat" }, clock), id: "c1", image: `media:${h(used)}` };
    await app.inject({ method: "POST", url: "/api/sync", payload: { since: 0, changes: [{ kind: "card", id: "c1", data: card }] }, headers: { cookie: `${COOKIE}=${a}` } });
    const gc = (app as unknown as { collectMediaGarbage: (t: number) => { forgotten: number; deleted: number } }).collectMediaGarbage;
    expect(gc(clock)).toEqual({ forgotten: 0, deleted: 0 }); // still within the grace period
    expect(gc(clock + 31 * 86_400_000)).toEqual({ forgotten: 1, deleted: 1 });
    expect(fs.existsSync(path.join(dir, h(used)))).toBe(true);
    expect(fs.existsSync(path.join(dir, h(unused)))).toBe(false);
    // the account goes away: its rows cascade, the file is removed on the next run
    db.exec("DELETE FROM users");
    expect(gc(clock + 32 * 86_400_000).deleted).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("reminders", () => {
  it("sends once at the chosen local time, not after studying, and drops dead subscriptions", async () => {
    const sent: string[] = [];
    let gone = false;
    const fake = (async (sub: { endpoint: string }) => {
      if (gone) throw Object.assign(new Error("gone"), { statusCode: 410 });
      sent.push(sub.endpoint);
      return { statusCode: 201 };
    }) as never;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kt-push-"));
    await app.close();
    db.close();
    db = openDb(":memory:");
    app = await buildApp(loadConfig({ WEB_DIR: "does-not-exist", DATA_DIR: dir }), db, { now: () => clock, setupToken: SETUP, pushSend: fake });
    const a = await admin();
    const sub = { endpoint: "https://push.example/abc", keys: { p256dh: "p256dh-key-xxxxxxxx", auth: "auth-key-xx" } };
    // Almaty is UTC+5: 20:00 local = 15:00 UTC
    const at = (h: number, m = 0, day = 5) => Date.UTC(2026, 10, day, h, m);
    expect((await post("/api/push/subscribe", { sub, time: "20:00", tz: "Mars/Olympus" }, a)).statusCode).toBe(400);
    expect((await post("/api/push/subscribe", { sub, time: "25:00", tz: "Asia/Almaty" }, a)).statusCode).toBe(400);
    expect((await post("/api/push/subscribe", { sub, time: "20:00", tz: "Asia/Almaty" }, a)).statusCode).toBe(200);
    const tick = (app as unknown as { pushTick: (t: number) => Promise<number> }).pushTick;
    expect(await tick(at(14, 59))).toBe(0);
    expect(await tick(at(15, 0))).toBe(1);
    expect(await tick(at(15, 0))).toBe(0); // once a day
    // next day the user studied in the morning: no reminder
    const rev = { id: "r1", cardId: "c1", deckId: "d1", grade: 2, at: at(4, 0, 6), interval: 1, ease: 2.5, state: "new", updatedAt: at(4, 0, 6) };
    await app.inject({ method: "POST", url: "/api/sync", payload: { since: 0, changes: [{ kind: "review", id: "r1", data: rev }] }, headers: { cookie: `${COOKIE}=${a}` } });
    expect(await tick(at(15, 0, 6))).toBe(0);
    // the browser dropped the subscription
    gone = true;
    expect(await tick(at(15, 0, 7))).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS n FROM push_subs").get() as { n: number }).n).toBe(0);
    expect(fs.existsSync(path.join(dir, "vapid.json"))).toBe(true);
    expect(sent).toEqual(["https://push.example/abc"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("friends", () => {
  async function friendPair() {
    const a = await admin();
    const code = await invite(a);
    const b = sessionOf(await post("/api/auth/register", { login: "dana", password: "correct-horse", invite: code }));
    return { a, b };
  }
  const sync = (cookie: string, changes: object[]) =>
    app.inject({ method: "POST", url: "/api/sync", payload: { since: 0, changes }, headers: { cookie: `${COOKIE}=${cookie}` } });
  const review = (id: string, at: number, grade: number) => ({
    kind: "review", id, data: { id, cardId: "c1", deckId: "d1", grade, at, interval: 1, ease: 2.5, state: "new", updatedAt: at },
  });

  it("sends a request by login, accepts it and shows each other in the rating", async () => {
    const { a, b } = await friendPair();
    expect((await post("/api/friends/request", { login: "nobody" }, a)).statusCode).toBe(404);
    expect((await post("/api/friends/request", { login: "aigerim" }, a)).statusCode).toBe(400);
    expect((await post("/api/friends/request", { login: "dana" }, a)).json().result).toBe("sent");
    const bList = (await get("/api/friends", b)).json();
    expect(bList.incoming.map((p: { login: string }) => p.login)).toEqual(["aigerim"]);
    // stats are private until the request is accepted
    const aId = bList.incoming[0].id;
    expect((await get(`/api/friends/${aId}/stats`, b)).statusCode).toBe(403);
    expect((await post("/api/friends/accept", { id: aId }, b)).statusCode).toBe(200);
    expect((await get("/api/friends", a)).json().friends.map((p: { login: string }) => p.login)).toEqual(["dana"]);
    // dana answers three cards today (two right) and one yesterday
    await sync(b, [review("r1", clock - 3600_000, 2), review("r2", clock - 1800_000, 0), review("r3", clock - 600_000, 3), review("r4", clock - 86_400_000, 2)]);
    const board = (await get("/api/friends/board", a)).json().rows;
    expect(board.map((r: { login: string }) => r.login)).toEqual(["dana", "aigerim"]);
    expect(board[0].stats).toMatchObject({ reviews7: 4, correct7: 3, points7: 7, streak: 2 });
  });

  it("adds through the personal link, hides progress and removes a friend", async () => {
    const { a, b } = await friendPair();
    const { code, url } = (await get("/api/friends", a)).json();
    expect(url).toContain(`#friend=${code}`);
    expect((await post("/api/friends/request", { code: "WRONGCODE" }, b)).statusCode).toBe(404);
    expect((await post("/api/friends/request", { code }, b)).json().result).toBe("sent");
    // the other side asking back makes them friends at once
    expect((await post("/api/friends/request", { login: "dana" }, a)).json().result).toBe("friends");
    expect((await post("/api/friends/profile", { hidden: true }, b)).json().hidden).toBe(true);
    const board = (await get("/api/friends/board", a)).json().rows;
    expect(board.find((r: { login: string }) => r.login === "dana")).toMatchObject({ hidden: true, stats: null });
    const danaId = board.find((r: { login: string }) => r.login === "dana").id;
    expect((await get(`/api/friends/${danaId}/stats`, a)).statusCode).toBe(403);
    expect((await post("/api/friends/profile", { tz: "Mars/Olympus" }, a)).statusCode).toBe(400);
    await post("/api/friends/remove", { id: danaId }, a);
    expect((await get("/api/friends", b)).json().friends).toEqual([]);
  });
});

describe("rooms", () => {
  async function adminAndRoom(env: Record<string, string> = {}) {
    if (Object.keys(env).length) {
      await app.close();
      db.close();
      await make(env);
    }
    const a = await admin();
    const room = (await post("/api/rooms", { name: "IELTS 2026" }, a)).json().id as string;
    const view = (await get(`/api/rooms/${room}`, a)).json();
    return { a, room, code: view.code as string, url: view.url as string };
  }

  it("a room link signs a new person up, joins them and lets them chat", async () => {
    const { a, room, code, url } = await adminAndRoom();
    expect(url).toContain(`#room=${code}`);
    expect((await get(`/api/rooms/preview?code=${code}`)).json()).toMatchObject({ name: "IELTS 2026", members: 1, full: false });
    // no invite code needed: the room link is the invitation
    const res = await post("/api/auth/register", { login: "dana", password: "correct-horse", room: code });
    expect(res.statusCode).toBe(201);
    expect(res.json().room.name).toBe("IELTS 2026");
    const b = sessionOf(res);
    const bView = (await get(`/api/rooms/${room}`, b)).json();
    expect(bView.members.map((m: { login: string }) => m.login)).toEqual(["aigerim", "dana"]);
    expect(bView.manage).toBe(false);
    expect(bView.code).toBeUndefined();
    expect((await post(`/api/rooms/${room}/messages`, { text: "  Привет всем!  " }, b)).statusCode).toBe(200);
    const msgs = (await get(`/api/rooms/${room}/messages`, a)).json().messages;
    expect(msgs.map((m: { login: string; text: string }) => `${m.login}: ${m.text}`)).toEqual(["dana: Привет всем!"]);
    expect((await get(`/api/rooms/${room}/messages?after=${msgs[0].id}`, a)).json().messages).toEqual([]);
    // only the room admin removes other people's messages
    const own = (await post(`/api/rooms/${room}/messages`, { text: "admin here" }, a)).json().message;
    expect((await post(`/api/rooms/${room}/messages/${own.id}/delete`, undefined, b)).statusCode).toBe(403);
    expect((await post(`/api/rooms/${room}/messages/${msgs[0].id}/delete`, undefined, a)).statusCode).toBe(200);
    expect((await get(`/api/rooms/${room}/board`, b)).json().rows).toHaveLength(2);
  });

  it("respects the member limit, a bad link and the admin's powers", async () => {
    const { a, room, code } = await adminAndRoom({ ROOM_MAX_MEMBERS: "2" });
    expect((await post("/api/auth/register", { login: "nobody", password: "correct-horse", room: "WRONG1234" })).statusCode).toBe(403);
    const b = sessionOf(await post("/api/auth/register", { login: "dana", password: "correct-horse", room: code }));
    expect((await post("/api/auth/register", { login: "timur", password: "correct-horse", room: code })).statusCode).toBe(409);
    const bId = (await get(`/api/rooms/${room}`, a)).json().members[1].id;
    // a member cannot manage; the admin can kick and make a new link
    expect((await post(`/api/rooms/${room}/rename`, { name: "Mine" }, b)).statusCode).toBe(403);
    expect((await post(`/api/rooms/${room}/kick`, { id: bId }, a)).statusCode).toBe(200);
    expect((await get(`/api/rooms/${room}`, b)).statusCode).toBe(403);
    await post(`/api/rooms/${room}/link`, undefined, a);
    expect((await post("/api/rooms/join", { code }, b)).statusCode).toBe(404);
  });

  it("the server admin sees and manages rooms they are not in; leaving hands the room over", async () => {
    const a = await admin();
    const inv = await invite(a);
    const b = sessionOf(await post("/api/auth/register", { login: "dana", password: "correct-horse", invite: inv }));
    const room = (await post("/api/rooms", { name: "Dana's room" }, b)).json().id as string;
    expect((await get("/api/rooms", a)).json().all.map((r: { name: string }) => r.name)).toEqual(["Dana's room"]);
    expect((await get(`/api/rooms/${room}`, a)).json()).toMatchObject({ member: false, manage: true });
    expect((await post(`/api/rooms/${room}/messages`, { text: "hi" }, a)).statusCode).toBe(403);
    expect((await post(`/api/rooms/${room}/rename`, { name: "Renamed" }, a)).statusCode).toBe(200);
    // dana leaves as the only member: the room is gone
    await post(`/api/rooms/${room}/leave`, undefined, b);
    expect((await get(`/api/rooms/${room}`, a)).statusCode).toBe(404);
  });
});

describe("shared decks and votes", () => {
  const D = 86_400_000;
  const base = { createdAt: 0, now: 1000 };
  it("the voting rule", () => {
    // a member's change in a room of 10: 6 of 10 for → passes at once (no one can turn it around)
    expect(decide({ ...base, yes: 6, no: 0, members: 10, byAdmin: false })).toBe("accepted");
    expect(decide({ ...base, yes: 5, no: 0, members: 10, byAdmin: false })).toBe("open");
    // 5 against out of 10: even with all the rest for it cannot be more than half
    expect(decide({ ...base, yes: 1, no: 5, members: 10, byAdmin: false })).toBe("rejected");
    // after 3 days only those who voted count: 3 for, 2 against = 60%
    expect(decide({ yes: 3, no: 2, members: 10, byAdmin: false, createdAt: 0, now: 3 * D })).toBe("accepted");
    // at least 3 votes are needed
    expect(decide({ yes: 2, no: 0, members: 10, byAdmin: false, createdAt: 0, now: 3 * D })).toBe("rejected");
    // the room admin needs more than 30%: 4 of 10 already settles it
    expect(decide({ ...base, yes: 4, no: 0, members: 10, byAdmin: true })).toBe("accepted");
    expect(decide({ yes: 1, no: 2, members: 10, byAdmin: true, createdAt: 0, now: 3 * D })).toBe("accepted");
    // more than half of the whole room is enough even without 3 votes; the admin alone is not
    expect(decide({ ...base, yes: 2, no: 0, members: 3, byAdmin: false })).toBe("accepted");
    expect(decide({ ...base, yes: 1, no: 0, members: 3, byAdmin: true })).toBe("open");
    // small rooms: alone → own vote is enough; two people → both must vote
    expect(decide({ ...base, yes: 1, no: 0, members: 1, byAdmin: false })).toBe("accepted");
    expect(decide({ ...base, yes: 1, no: 0, members: 2, byAdmin: true })).toBe("open");
    expect(decide({ ...base, yes: 2, no: 0, members: 2, byAdmin: false })).toBe("accepted");
    expect(decide({ ...base, yes: 1, no: 1, members: 2, byAdmin: false })).toBe("rejected");
    expect(decide({ ...base, yes: 1, no: 1, members: 2, byAdmin: true })).toBe("accepted");
  });

  it("share a deck, propose changes, vote, and pull them into a copy", async () => {
    const a = await admin();
    const room = (await post("/api/rooms", { name: "Group" }, a)).json().id as string;
    const code = (await get(`/api/rooms/${room}`, a)).json().code as string;
    const join = async (login: string) => sessionOf(await post("/api/auth/register", { login, password: "correct-horse", room: code }));
    const b = await join("dana");
    const c = await join("timur");

    const deck = (await post(`/api/rooms/${room}/decks`, {
      name: "Unit 1", lang: "en-US",
      cards: [{ word: "apple", translation: "яблоко" }, { word: "pear", translation: "груша", junk: "x" }],
    }, b));
    expect(deck.statusCode).toBe(400); // unknown field
    const id = (await post(`/api/rooms/${room}/decks`, { name: "Unit 1", lang: "en-US", cards: [{ word: "apple", translation: "яблоко" }, { word: "pear", translation: "груша" }] }, b)).json().id as string;
    expect((await get(`/api/rooms/${room}/decks`, c)).json().decks[0]).toMatchObject({ name: "Unit 1", cards: 2, open: 0, addedBy: "dana" });
    const view = (await get(`/api/rooms/${room}/decks/${id}`, c)).json();
    const pear = view.cards.find((x: { word: string }) => x.word === "pear").id as string;

    // timur (a member) proposes a fix: 1 of 3 so far → open
    const p1 = (await post(`/api/rooms/${room}/decks/${id}/proposals`, { action: "edit", cardId: pear, card: { word: "pear", translation: "груша (фрукт)" } }, c)).json();
    expect(p1.status).toBe("open");
    // dana for → 2 of 3 is more than half whatever aigerim does
    expect((await post(`/api/rooms/${room}/proposals/${p1.id}/vote`, { yes: true }, b)).json().status).toBe("accepted");
    // the room admin adds a card: 1 of 3 (33%) is more than 30%, but 3 votes are needed → waits
    const p2 = (await post(`/api/rooms/${room}/decks/${id}/proposals`, { action: "add", card: { word: "plum", translation: "слива" } }, a)).json();
    expect(p2.status).toBe("open");
    expect((await post(`/api/rooms/${room}/proposals/${p2.id}/vote`, { yes: false }, b)).json().status).toBe("open");
    // a delete that nobody else supports: after 3 days with 1 vote it is rejected
    const p3 = (await post(`/api/rooms/${room}/decks/${id}/proposals`, { action: "delete", cardId: pear }, c)).json();
    expect((await post(`/api/rooms/${room}/proposals/${p3.id}/vote`, { yes: false }, b)).json().status).toBe("open");
    expect((await post(`/api/rooms/${room}/proposals/${p3.id}/vote`, { yes: false }, a)).json().status).toBe("rejected");
    // timur votes on the admin's card: 2 for, 1 against → passes
    expect((await post(`/api/rooms/${room}/proposals/${p2.id}/vote`, { yes: true }, c)).json().status).toBe("accepted");

    const after = (await get(`/api/rooms/${room}/decks/${id}/changes`, a)).json();
    expect(after.rev).toBe(3);
    expect(after.cards.map((x: { word: string; translation: string }) => `${x.word}=${x.translation}`)).toEqual(["apple=яблоко", "pear=груша (фрукт)", "plum=слива"]);
    expect(after.cards.find((x: { word: string }) => x.word === "plum").rev).toBe(3);

    // a vote that stays open is decided when its 3 days are over
    const saved = clock;
    try {
      const p4 = (await post(`/api/rooms/${room}/decks/${id}/proposals`, { action: "edit", cardId: pear, card: { word: "pear", translation: "груша!" } }, c)).json();
      await post(`/api/rooms/${room}/proposals/${p4.id}/vote`, { yes: true }, b);
      expect((await get(`/api/rooms/${room}/decks/${id}`, a)).json().proposals.find((p: { id: number }) => p.id === p4.id).status).toBe("accepted");
      const p5 = (await post(`/api/rooms/${room}/decks/${id}/proposals`, { action: "delete", cardId: pear }, b)).json();
      clock += 3 * D + 1;
      expect((await get(`/api/rooms/${room}/decks/${id}`, a)).json().proposals.find((p: { id: number }) => p.id === p5.id).status).toBe("rejected");
    } finally {
      clock = saved;
    }

    // only members vote; only the author withdraws; dana (who added it) can remove the deck
    const outsiderRoom = (await post(`/api/rooms/${room}/proposals/${p1.id}/vote`, { yes: true }, a)).statusCode;
    expect(outsiderRoom).toBe(409); // already decided
    const p6 = (await post(`/api/rooms/${room}/decks/${id}/proposals`, { action: "add", card: { word: "kiwi" } }, c)).json();
    expect((await post(`/api/rooms/${room}/proposals/${p6.id}/withdraw`, undefined, b)).statusCode).toBe(403);
    expect((await post(`/api/rooms/${room}/proposals/${p6.id}/withdraw`, undefined, c)).statusCode).toBe(200);
    expect((await post(`/api/rooms/${room}/decks/${id}/delete`, undefined, c)).statusCode).toBe(403);
    expect((await post(`/api/rooms/${room}/decks/${id}/delete`, undefined, b)).statusCode).toBe(200);
    expect((await get(`/api/rooms/${room}/decks`, a)).json().decks).toEqual([]);
  });
});

describe("topics for chosen people in a room", () => {
  it("only the chosen members see a topic, and leaving the room takes the access away", async () => {
    const a = await admin();
    const room = (await post("/api/rooms", { name: "Group" }, a)).json().id as string;
    const code = (await get(`/api/rooms/${room}`, a)).json().code as string;
    const join = async (login: string) => sessionOf(await post("/api/auth/register", { login, password: "correct-horse", room: code }));
    const b = await join("dana");
    const c = await join("timur");
    const idOf = async (login: string) => (await get(`/api/rooms/${room}`, a)).json().members.find((m: { login: string }) => m.login === login).id as string;
    const [dana, timur] = [await idOf("dana"), await idOf("timur")];
    const share = async (name: string, extra = {}, who = a) =>
      post(`/api/rooms/${room}/decks`, { name, kind: "subject", cards: [{ word: "Q", translation: "A", wrong: "B\nC" }, { word: "Q2", translation: "A2" }], ...extra }, who);
    const names = async (who: string) => (await get(`/api/rooms/${room}/decks`, who)).json().decks.map((d: { name: string }) => d.name).sort();

    const eng = (await share("English", { for: [dana] })).json().id as string;
    const ped = (await share("Pedagogy")).json().id as string;
    const inc = (await share("Inclusion")).json().id as string;
    // a topic with its own wrong options can be shared
    expect((await get(`/api/rooms/${room}/decks/${eng}`, b)).json().cards[0].wrong).toBe("B\nC");
    expect(await names(b)).toEqual(["English", "Inclusion", "Pedagogy"]);
    expect(await names(c)).toEqual(["Inclusion", "Pedagogy"]);

    // several topics and people at once; an unknown person is skipped
    const access = (decks: string[], people: string[] | null, who = a) => post(`/api/rooms/${room}/decks/access`, { decks, for: people }, who);
    expect((await access([ped, inc], [timur, "nobody"])).statusCode).toBe(200);
    expect(await names(a)).toEqual(["English", "Inclusion", "Pedagogy"]);
    expect(await names(b)).toEqual(["English"]);
    expect(await names(c)).toEqual(["Inclusion", "Pedagogy"]);
    const list = (await get(`/api/rooms/${room}/decks`, a)).json().decks as { id: string; for: string[] | null }[];
    expect(list.find((d) => d.id === ped)!.for).toEqual([timur]);
    expect((await get(`/api/rooms/${room}/decks`, c)).json().decks[0]).not.toHaveProperty("for");

    // a hidden topic can't be reached by its address either
    const prop = (await post(`/api/rooms/${room}/decks/${ped}/proposals`, { action: "add", card: { word: "Q3" } }, c)).json();
    expect(prop.status).toBe("open");
    // the topic is for two people (timur and the room admin), so the vote counts two, not three
    expect((await get(`/api/rooms/${room}/decks/${ped}`, c)).json().members).toBe(2);
    expect((await get(`/api/rooms/${room}/decks/${ped}`, b)).statusCode).toBe(404);
    expect((await get(`/api/rooms/${room}/decks/${ped}/changes`, b)).statusCode).toBe(404);
    expect((await post(`/api/rooms/${room}/decks/${ped}/proposals`, { action: "add", card: { word: "Z" } }, b)).statusCode).toBe(404);
    expect((await post(`/api/rooms/${room}/proposals/${prop.id}/vote`, { yes: true }, b)).statusCode).toBe(404);

    // only the room admin decides; a bad topic changes nothing
    expect((await access([ped], null, c)).statusCode).toBe(403);
    expect((await share("Mine", { for: [timur] }, c)).statusCode).toBe(403);
    expect((await access([ped, "missing"], null)).statusCode).toBe(404);
    expect(await names(b)).toEqual(["English"]);

    // the one who added a topic keeps seeing it
    const own = (await share("Dana's", {}, b)).json().id as string;
    await access([own], [timur]);
    expect(await names(b)).toEqual(["Dana's", "English"]);

    // removed from the room and back by the link: the old access doesn't return
    await post(`/api/rooms/${room}/kick`, { id: timur }, a);
    await post("/api/rooms/join", { code }, c);
    expect(await names(c)).toEqual([]);
    expect((await access([ped, inc], null)).statusCode).toBe(200);
    expect(await names(c)).toEqual(["Inclusion", "Pedagogy"]);
  });
});

describe("test results in a room", () => {
  it("keeps the best and the last result, respects access and hidden progress", async () => {
    const a = await admin();
    const room = (await post("/api/rooms", { name: "Group" }, a)).json().id as string;
    const code = (await get(`/api/rooms/${room}`, a)).json().code as string;
    const b = sessionOf(await post("/api/auth/register", { login: "dana", password: "correct-horse", room: code }));
    const c = sessionOf(await post("/api/auth/register", { login: "timur", password: "correct-horse", room: code }));
    const dana = (await get(`/api/rooms/${room}`, a)).json().members.find((m: { login: string }) => m.login === "dana").id as string;
    const deck = (await post(`/api/rooms/${room}/decks`, { name: "T", cards: [{ word: "Q", translation: "A" }], for: [dana] }, a)).json().id as string;
    const url = `/api/rooms/${room}/decks/${deck}/results`;
    const rows = async (who: string) => (await get(url, who)).json().rows;

    expect(await rows(b)).toEqual([]);
    expect((await post(url, { right: 8, total: 10 }, b)).statusCode).toBe(200);
    expect((await post(url, { right: 16, total: 20 }, b)).statusCode).toBe(200); // the same share, a longer test
    expect((await post(url, { right: 3, total: 10 }, b)).statusCode).toBe(200);
    expect(await rows(b)).toMatchObject([{ login: "dana", me: true, right: 16, total: 20, lastRight: 3, lastTotal: 10, tries: 3 }]);
    await post(url, { right: 9, total: 10 }, a);
    expect((await rows(b)).map((r: { login: string }) => r.login)[1]).toBe("dana");

    expect((await post(url, { right: 11, total: 10 }, b)).statusCode).toBe(400);
    expect((await post(url, { right: 0, total: 0 }, b)).statusCode).toBe(400);
    // no access to the topic: neither read nor write
    expect((await get(url, c)).statusCode).toBe(404);
    expect((await post(url, { right: 1, total: 1 }, c)).statusCode).toBe(404);
    // hidden progress: only the person sees it
    await post("/api/friends/profile", { hidden: true }, b);
    expect(await rows(a)).toHaveLength(1);
    expect(await rows(b)).toHaveLength(2);
    // leaving the room removes the result
    await post(`/api/rooms/${room}/kick`, { id: dana }, a);
    await post("/api/friends/profile", { hidden: false }, b);
    expect(await rows(a)).toHaveLength(1);
  });
});

describe("meaning check of typed answers", () => {
  it("needs an account, checks the input and answers with the AI's verdict", async () => {
    await app.close();
    db.close();
    db = openDb(":memory:");
    const fake = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true,"why":"Синоним"}' } }] }))) as unknown as typeof fetch;
    app = await buildApp(loadConfig({ WEB_DIR: "does-not-exist", AI_KEY: "k" }), db, { now: () => clock, setupToken: SETUP, fetch: fake });
    const item = { q: "huge", expected: "огромный", given: "очень большой" };
    expect((await post("/api/ai/check", item)).statusCode).toBe(401);
    const me = await admin();
    expect((await post("/api/ai/check", { ...item, given: "" }, me)).statusCode).toBe(400);
    const res = await post("/api/ai/check", item, me);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, why: "Синоним" });
  });

  it("says so when the AI is not set up", async () => {
    const me = await admin();
    const res = await post("/api/ai/check", { q: "huge", expected: "огромный", given: "большой" }, me);
    expect(res.statusCode).toBe(503);
  });
});

describe("sentences for words", () => {
  it("needs an account, checks the input and keeps the answer in the database", async () => {
    await app.close();
    db.close();
    db = openDb(":memory:");
    let calls = 0;
    const content = JSON.stringify({ items: [{ n: 1, about: "Двигаться в воде.", examples: [{ s: "We swim in the sea.", t: "Мы плаваем в море." }] }] });
    const fake = (async () => (calls++, new Response(JSON.stringify({ choices: [{ message: { content } }] })))) as unknown as typeof fetch;
    app = await buildApp(loadConfig({ WEB_DIR: "does-not-exist", AI_KEY: "k" }), db, { now: () => clock, setupToken: SETUP, fetch: fake });
    const ask = { items: [{ word: "swim", tr: "плавать" }], lang: "en", to: "ru" };
    expect((await post("/api/ai/usage", ask)).statusCode).toBe(401);
    const me = await admin();
    expect((await post("/api/ai/usage", { ...ask, items: [] }, me)).statusCode).toBe(400);
    expect((await post("/api/ai/usage", { ...ask, items: Array(11).fill({ word: "a" }) }, me)).statusCode).toBe(400);
    const res = await post("/api/ai/usage", ask, me);
    expect(res.json()).toEqual({ items: [{ about: "Двигаться в воде.", examples: [{ s: "We swim in the sea.", t: "Мы плаваем в море." }] }] });
    expect((await post("/api/ai/usage", ask, me)).json()).toEqual(res.json());
    expect(calls).toBe(1);
  });
});

describe("shared tests in rooms", () => {
  it("a shared card keeps its own wrong options", () => {
    expect(cleanCard({ word: " Символ золота ", translation: "Au", wrong: "Ag\nCu", image: "x" })).toEqual({ word: "Символ золота", translation: "Au", wrong: "Ag\nCu" });
  });
});
