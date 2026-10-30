import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp, COOKIE } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type DB } from "./db.ts";
import { backupNow } from "./backup.ts";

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
