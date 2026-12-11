import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import type { Config } from "./config.ts";
import type { DB } from "./db.ts";
import { makeRepo, type User } from "./repo.ts";
import { BusyError, dummyHash, hashPassword, safeEqual, verifyPassword } from "./crypto.ts";
import { makeSync, MAX_RECORDS_PER_USER } from "./sync.ts";
import { makeDict } from "./dict.ts";
import { GenError, makeGenerator, MAX_TEXT_CHARS, MAX_USAGE_ITEMS, type CheckItem, type Focus, type Kind, type OptionItem, type UsageItem } from "./generate.ts";
import { makeMedia, MEDIA_MAX_BYTES, MEDIA_TYPES, isHash } from "./media.ts";
import { makePush, validTz, type PushSend, type PushSub } from "./push.ts";
import { makeSocial, SocialError } from "./social.ts";
import { makePeople } from "./people.ts";
import { makeRooms, MAX_MESSAGE, RoomError } from "./rooms.ts";
import { makeShared, MAX_CARDS, SharedError } from "./shared.ts";
import { isValidRecord, SYNC_KINDS, type SyncChange } from "@kaytadan/core";

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
    sessionToken: string | null;
  }
}

export const COOKIE = "kt_session";
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60_000;
const INVITE_DAYS = 7;
const RESET_HOURS = 12;

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: https://api.dictionaryapi.dev https://upload.wikimedia.org",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

const str = (min: number, max: number, extra: object = {}) => ({ type: "string", minLength: min, maxLength: max, ...extra });
const body = (props: Record<string, object>, required: string[]) => ({
  body: { type: "object", additionalProperties: false, required, properties: props },
});
const LOGIN = str(3, 32, { pattern: "^[A-Za-z0-9_.-]+$" });
const PASSWORD = str(8, 128);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface AppOptions {
  logger?: boolean;
  now?: () => number;
  /** one-time code required to create the very first (admin) account; printed by main.ts */
  setupToken?: string;
  /** network access for dictionaries (replaced in tests) */
  fetch?: typeof fetch;
  /** push delivery (replaced in tests) */
  pushSend?: PushSend;
}

const IP_LITERAL = /^(\d{1,3}(\.\d{1,3}){3}|\[?[0-9a-f:]+\]?)$/i;

export async function buildApp(cfg: Config, db: DB, opts: AppOptions = {}) {
  const now = opts.now ?? Date.now;
  const repo = makeRepo(db);
  const social = makeSocial(db);
  const people = makePeople(db, social);
  const rooms = makeRooms(db, { maxMembers: cfg.roomMaxMembers, perUser: cfg.roomsPerUser });
  const shared = makeShared(db);
  const sync = makeSync(db);
  const dict = makeDict(db, { fetch: opts.fetch ?? fetch, ollamaUrl: cfg.ollamaUrl, ollamaModel: cfg.ollamaModel });
  const gen = makeGenerator({ fetch: opts.fetch ?? fetch, url: cfg.aiUrl, key: cfg.aiKey, model: cfg.aiModel, backupModel: cfg.aiBackupModel, cache: dict.store(now) });
  const media = makeMedia(db, cfg.mediaDir, cfg.mediaQuotaBytes);
  const push = makePush(db, cfg.dataDir, cfg.publicUrl ?? "mailto:kaytadan@localhost", opts.pushSend);
  const app = Fastify({
    trustProxy: ["127.0.0.1", "::1"],
    bodyLimit: 64 * 1024,
    // reject unknown fields instead of silently dropping them
    ajv: { customOptions: { removeAdditional: false } },
    logger: opts.logger
      ? { redact: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'] }
      : false,
  });

  await app.register(cookie);
  // pictures and recordings arrive as raw bytes
  app.addContentTypeParser(/^(audio|image)\/[a-z0-9.+-]+$/i, { parseAs: "buffer", bodyLimit: MEDIA_MAX_BYTES }, (_req, body, done) => done(null, body));
  await app.register(rateLimit, { max: 300, timeWindow: "1 minute" });
  const strict = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  app.decorateRequest("user", null);
  app.decorateRequest("sessionToken", null);

  // Security headers on everything; no caching of API answers.
  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    const type = String(reply.getHeader("content-type") ?? "");
    if (type.startsWith("text/html")) reply.header("Content-Security-Policy", CSP);
    if (req.protocol === "https") reply.header("Strict-Transport-Security", "max-age=15552000");
    return payload;
  });

  // DNS-rebinding protection: answer only to our own names (and bare IPs, which rebinding can't use).
  const allowedNames = new Set(["localhost", ...cfg.allowedHosts]);
  if (cfg.publicUrl) allowedNames.add(new URL(cfg.publicUrl).hostname);
  app.addHook("onRequest", async (req) => {
    const name = req.hostname.toLowerCase();
    if (!allowedNames.has(name) && !IP_LITERAL.test(name)) throw new HttpError(421, "Неизвестный адрес сервера");
  });

  // Cross-site request protection: state-changing API calls must come from this site.
  // Hosts are compared after URL normalization, so "localhost:80" and "localhost" match for http.
  const allowedOrigins = new Set<string>();
  if (cfg.publicUrl) allowedOrigins.add(new URL(cfg.publicUrl).origin);
  for (const o of cfg.webOrigins) {
    try {
      allowedOrigins.add(new URL(o).origin);
    } catch {
      app.log.warn(`WEB_ORIGINS: skipped "${o}"`);
    }
  }
  app.addHook("onRequest", async (req) => {
    if (!req.url.startsWith("/api/") || ["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    const origin = req.headers.origin;
    if (!origin) return;
    let given: string, own: string;
    try {
      given = new URL(origin).origin;
      own = new URL(`${req.protocol}://${req.host}`).origin;
    } catch {
      throw new HttpError(403, "Запрос отклонён");
    }
    if (given !== own && !allowedOrigins.has(given)) throw new HttpError(403, "Запрос отклонён");
  });

  // Who is asking: session cookie or bearer token (for desktop/mobile apps later).
  app.addHook("preHandler", async (req) => {
    if (!req.url.startsWith("/api/")) return;
    const auth = req.headers.authorization;
    const token = req.cookies[COOKIE] ?? (auth?.startsWith("Bearer ") ? auth.slice(7) : undefined);
    if (!token || token.length > 100) return;
    const user = repo.sessionUser(token, cfg.sessionDays, now());
    if (user) {
      req.user = user;
      req.sessionToken = token;
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError || err instanceof GenError || err instanceof SocialError || err instanceof RoomError || err instanceof SharedError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof BusyError) return reply.code(503).send({ error: "Сервер занят, попробуйте через несколько секунд" });
    const e = err as { validation?: unknown; statusCode?: number; message?: string };
    if (e.validation) return reply.code(400).send({ error: "Проверьте введённые данные" });
    if (e.statusCode === 429) return reply.code(429).send({ error: "Слишком много запросов. Подождите минуту." });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: "Некорректный запрос" });
    req.log.error(err);
    return reply.code(500).send({ error: "Ошибка на сервере. Попробуйте ещё раз." });
  });

  const publicHttps = !!cfg.publicUrl?.startsWith("https://");
  const publicName = cfg.publicUrl ? new URL(cfg.publicUrl).hostname : null;
  const setSession = (req: FastifyRequest, reply: FastifyReply, userId: string) => {
    const token = repo.createSession(userId, cfg.sessionDays, req.headers["user-agent"], now());
    reply.setCookie(COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: req.protocol === "https" || (publicHttps && req.hostname === publicName),
      maxAge: cfg.sessionDays * 86_400,
    });
    return token;
  };
  const needUser = (req: FastifyRequest): User => {
    if (!req.user) throw new HttpError(401, "Нужно войти в аккаунт");
    return req.user;
  };
  const needAdmin = (req: FastifyRequest): User => {
    const u = needUser(req);
    if (!u.isAdmin) throw new HttpError(403, "Только для администратора");
    return u;
  };
  // Links in invites and password resets lead to the site the admin is using: the Vercel address
  // from WEB_ORIGINS when the request came from there, otherwise PUBLIC_URL or this server.
  const origin = (req: FastifyRequest) => {
    const from = req.headers.origin;
    if (from && cfg.webOrigins.some((o) => o === from)) return from;
    return cfg.publicUrl ?? `${req.protocol}://${req.host}`;
  };

  // Failed logins are counted per (login, address): after 5 misses that pair waits 15 minutes.
  // Keying by address too means a stranger can't lock the real owner out of their own account.
  const fails = new Map<string, { n: number; until: number; at: number }>();
  const failKey = (login: string, ip: string) => `${login.toLowerCase()}|${ip}`;
  const lockLeft = (k: string) => {
    const f = fails.get(k);
    return f && f.until > now() ? Math.ceil((f.until - now()) / 60_000) : 0;
  };
  const prune = () => {
    const t = now();
    for (const [k, f] of fails) if (f.until < t && t - f.at > LOCK_MS) fails.delete(k);
    // still too many: drop the oldest entries, never the whole map
    for (const k of fails.keys()) {
      if (fails.size <= 10_000) break;
      fails.delete(k);
    }
  };
  const noteFail = (k: string) => {
    if (fails.size > 10_000) prune();
    const f = fails.get(k) ?? { n: 0, until: 0, at: 0 };
    f.at = now();
    f.n++;
    if (f.n >= LOCK_AFTER) {
      f.until = now() + LOCK_MS;
      f.n = 0;
    }
    fails.delete(k);
    fails.set(k, f);
  };

  /* ---------- Public ---------- */
  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/auth/status", async () => ({
    registration: !repo.hasUsers() ? "first" : cfg.openRegistration ? "open" : "invite",
  }));

  // 200 with user: null when signed out, so a normal visit doesn't log an error in the browser
  app.get("/api/me", async (req) => ({ user: req.user }));

  app.post<{ Body: { login: string; password: string; invite?: string; setup?: string; room?: string } }>(
    "/api/auth/register",
    { ...strict, schema: body({ login: LOGIN, password: PASSWORD, invite: str(0, 32), setup: str(0, 64), room: str(0, 32) }, ["login", "password"]) },
    async (req, reply) => {
      const { login, password } = req.body;
      const invite = req.body.invite?.trim().toUpperCase() || null;
      // a room link works as an invitation to the app, as long as the room has space
      const room = req.body.room?.trim() ? rooms.preview(req.body.room) : null;
      if (req.body.room?.trim() && !room) throw new HttpError(403, "Ссылка на комнату недействительна");
      if (room?.full) throw new HttpError(409, "Комната заполнена");
      const byRoom = !!room && !invite;
      const setupOk = !!opts.setupToken && !!req.body.setup && safeEqual(req.body.setup.trim(), opts.setupToken);
      const first = !repo.hasUsers();
      if (first && !setupOk) throw new HttpError(403, "Для первого аккаунта нужен код настройки из окна сервера");
      if (!first && !cfg.openRegistration && !byRoom) {
        if (!invite) throw new HttpError(403, "Нужен код приглашения");
        const st = repo.inviteState(invite, now());
        if (st === "used") throw new HttpError(403, "Этот код приглашения уже использован");
        if (st === "expired") throw new HttpError(403, "Срок действия кода приглашения истёк");
        if (st !== "ok") throw new HttpError(403, "Код приглашения не найден");
      }
      if (repo.findByLogin(login)) throw new HttpError(409, "Этот логин уже занят");
      const hash = await hashPassword(password);
      let user: User;
      try {
        // the final first-user / invite decision is made inside one transaction (no races)
        user = repo.createUser(login, hash, { invite, openRegistration: cfg.openRegistration || byRoom, setupOk }, now());
      } catch (e) {
        const msg = String((e as Error).message);
        if (msg.includes("UNIQUE")) throw new HttpError(409, "Этот логин уже занят");
        if (msg === "setup required") throw new HttpError(403, "Для первого аккаунта нужен код настройки из окна сервера");
        if (msg === "invite required") throw new HttpError(403, "Нужен код приглашения");
        if (msg.includes("invite")) throw new HttpError(403, "Этот код приглашения уже использован");
        throw e;
      }
      setSession(req, reply, user.id);
      let joined: { id: string; name: string } | null = null;
      if (room && req.body.room) {
        try {
          joined = rooms.joinByCode(req.body.room, user.id, now());
        } catch {
          /* the room filled up a moment ago: the account still works */
        }
      }
      return reply.code(201).send({ user, room: joined });
    },
  );

  app.post<{ Body: { login: string; password: string } }>(
    "/api/auth/login",
    { ...strict, schema: body({ login: str(1, 64), password: str(1, 256) }, ["login", "password"]) },
    async (req, reply) => {
      const { login, password } = req.body;
      const key = failKey(login, req.ip);
      const wait = lockLeft(key);
      if (wait) throw new HttpError(429, `Слишком много неудачных попыток. Попробуйте через ${wait} мин.`);
      const found = repo.findByLogin(login);
      const ok = await verifyPassword(password, found?.passwordHash ?? (await dummyHash()));
      if (!found || !ok) {
        noteFail(key);
        throw new HttpError(401, "Неверный логин или пароль");
      }
      fails.delete(key);
      setSession(req, reply, found.user.id);
      return { user: found.user };
    },
  );

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.sessionToken) repo.deleteSession(req.sessionToken);
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });

  app.post<{ Body: { current: string; next: string } }>(
    "/api/auth/password",
    { ...strict, schema: body({ current: str(1, 256), next: PASSWORD }, ["current", "next"]) },
    async (req) => {
      const u = needUser(req);
      const found = repo.findById(u.id)!;
      if (!(await verifyPassword(req.body.current, found.passwordHash))) throw new HttpError(400, "Текущий пароль неверный");
      repo.setPassword(u.id, await hashPassword(req.body.next), now());
      repo.deleteOtherSessions(u.id, req.sessionToken!);
      return { ok: true };
    },
  );

  app.post<{ Body: { token: string; password: string } }>(
    "/api/auth/reset",
    { ...strict, schema: body({ token: str(10, 100), password: PASSWORD }, ["token", "password"]) },
    async (req, reply) => {
      const hash = await hashPassword(req.body.password);
      const userId = repo.consumeReset(req.body.token, now());
      if (!userId) throw new HttpError(400, "Ссылка для сброса недействительна или устарела");
      repo.setPassword(userId, hash, now());
      repo.deleteAllSessions(userId);
      setSession(req, reply, userId);
      return { user: repo.findById(userId)!.user };
    },
  );

  /* ---------- Sync ---------- */
  // One round trip: the device sends its changes, then gets everything newer than its cursor
  // (including the merged versions of what it just sent).
  app.post<{ Body: { since: number; changes: SyncChange[] } }>(
    "/api/sync",
    {
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["since", "changes"],
          properties: {
            since: { type: "integer", minimum: 0 },
            changes: {
              type: "array",
              maxItems: 500,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["kind", "id", "data"],
                properties: { kind: { enum: SYNC_KINDS }, id: str(1, 64), data: { type: "object" } },
              },
            },
          },
        },
      },
    },
    async (req) => {
      const u = needUser(req);
      // a broken or oversized record is skipped and reported — it must not block everything else
      const valid = req.body.changes.filter((c) => isValidRecord(c.kind, c.id, c.data));
      const rejected = req.body.changes.filter((c) => !valid.includes(c)).map((c) => `${c.kind}:${c.id}`).slice(0, 50);
      if (rejected.length) req.log.warn({ userId: u.id, rejected: rejected.length }, "sync: records rejected");
      try {
        sync.push(u.id, valid);
      } catch (e) {
        if ((e as Error).message === "quota") throw new HttpError(413, `Превышен лимит: ${MAX_RECORDS_PER_USER} записей на аккаунт`);
        throw e;
      }
      // a cursor ahead of the server means the database was restored from a backup: start over
      const reset = req.body.since > sync.head();
      return { ...sync.pull(u.id, reset ? 0 : req.body.since), userId: u.id, rejected, reset };
    },
  );

  /* ---------- Dictionaries ---------- */
  app.get("/api/dict/status", async (req) => {
    needUser(req);
    return dict.status();
  });

  app.get<{ Querystring: { word: string; lang: string; to?: string; tr?: string } }>(
    "/api/dict",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["word", "lang"],
          properties: {
            word: str(1, 100),
            lang: { type: "string", pattern: "^[a-z]{2,3}$" },
            to: { type: "string", pattern: "^[a-z]{2,3}$" },
            tr: str(0, 200),
          },
        },
      },
    },
    async (req) => {
      const u = needUser(req);
      const { word, lang, to = "ru", tr } = req.query;
      return dict.lookup(word, lang, to, tr || undefined, now(), u.id);
    },
  );

  /* ---------- Cards and tests from a document ---------- */
  app.get("/api/ai/status", async (req) => {
    needUser(req);
    return gen.status();
  });

  app.post<{ Body: { kind: Kind; text: string; count: number; lang: string; focus?: Focus; avoid?: string[] } }>(
    "/api/ai/generate",
    {
      config: { rateLimit: { max: 6, timeWindow: "1 minute" } },
      bodyLimit: 256 * 1024,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "text", "count", "lang"],
          properties: {
            kind: { type: "string", enum: ["cards", "quiz", "summary"] },
            text: str(50, MAX_TEXT_CHARS * 2),
            count: { type: "integer", minimum: 3, maximum: 30 },
            lang: { type: "string", pattern: "^[a-z]{2,3}$" },
            focus: { type: "string", enum: ["words", "terms", "dates"] },
            // what the student already has from this text
            avoid: { type: "array", maxItems: 60, items: str(1, 200) },
          },
        },
      },
    },
    async (req) => {
      const u = needUser(req);
      const { kind, text, count, lang, focus, avoid } = req.body;
      return gen.generate(u.id, kind, text, count, lang, now(), focus, avoid);
    },
  );

  // wrong options for a test built from the user's own cards
  app.post<{ Body: { items: OptionItem[]; lang: string } }>(
    "/api/ai/options",
    {
      config: { rateLimit: { max: 6, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["items", "lang"],
          properties: {
            items: {
              type: "array",
              minItems: 1,
              maxItems: 30,
              items: { type: "object", additionalProperties: false, required: ["q", "a"], properties: { q: str(1, 500), a: str(1, 500) } },
            },
            lang: { type: "string", pattern: "^[a-z]{2,3}$" },
          },
        },
      },
    },
    async (req) => gen.options(needUser(req).id, req.body.items, req.body.lang, now()),
  );

  // is a typed answer right in meaning (a synonym, another translation)? asked only when the letters didn't match
  app.post<{ Body: CheckItem }>(
    "/api/ai/check",
    {
      config: { rateLimit: { max: 40, timeWindow: "1 minute" } },
      schema: body({ q: str(1, 500), expected: str(1, 500), given: str(1, 300) }, ["q", "expected", "given"]),
    },
    async (req) => gen.check(needUser(req).id, req.body, now()),
  );

  // simple sentences with translations for the words being studied
  app.post<{ Body: { items: UsageItem[]; lang: string; to: string } }>(
    "/api/ai/usage",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["items", "lang", "to"],
          properties: {
            items: {
              type: "array",
              minItems: 1,
              maxItems: MAX_USAGE_ITEMS,
              items: { type: "object", additionalProperties: false, required: ["word"], properties: { word: str(1, 100), tr: str(0, 200), example: str(0, 200) } },
            },
            lang: { type: "string", pattern: "^[a-z]{2,3}$" },
            to: { type: "string", pattern: "^[a-z]{2,3}$" },
          },
        },
      },
    },
    async (req) => gen.usage(needUser(req).id, req.body.items, req.body.lang, req.body.to, now()),
  );

  /* ---------- Friends ---------- */
  const idBody = body({ id: str(1, 64) }, ["id"]);
  app.get("/api/friends", async (req) => {
    const u = needUser(req);
    const code = social.myCode(u.id);
    return { code, url: `${origin(req)}/#friend=${code}`, hidden: social.profile(u.id).hidden, ...social.list(u.id) };
  });
  app.post<{ Body: { login?: string; code?: string } }>(
    "/api/friends/request",
    { ...strict, schema: body({ login: str(1, 32), code: str(4, 16) }, []) },
    async (req) => {
      const u = needUser(req);
      if (!req.body.login && !req.body.code) throw new HttpError(400, "Укажите логин друга");
      return social.request(u.id, req.body, now());
    },
  );
  app.post<{ Body: { id: string } }>("/api/friends/accept", { schema: idBody }, async (req) => {
    social.accept(needUser(req).id, req.body.id, now());
    return { ok: true };
  });
  app.post<{ Body: { id: string } }>("/api/friends/decline", { schema: idBody }, async (req) => {
    social.decline(needUser(req).id, req.body.id);
    return { ok: true };
  });
  app.post<{ Body: { id: string } }>("/api/friends/cancel", { schema: idBody }, async (req) => {
    social.cancel(needUser(req).id, req.body.id);
    return { ok: true };
  });
  app.post<{ Body: { id: string } }>("/api/friends/remove", { schema: idBody }, async (req) => {
    social.remove(needUser(req).id, req.body.id);
    return { ok: true };
  });
  app.get("/api/friends/board", async (req) => {
    const u = needUser(req);
    return { days: 7, rows: social.board(u.id, u.login, now()) };
  });
  app.get<{ Params: { id: string } }>("/api/friends/:id/stats", async (req) => {
    const u = needUser(req);
    const id = req.params.id;
    if (id !== u.id && !social.areFriends(u.id, id)) throw new HttpError(403, "Прогресс видят только друзья");
    if (id !== u.id && social.profile(id).hidden) throw new HttpError(403, "Пользователь скрыл свой прогресс");
    return social.stats(id, now());
  });
  app.post<{ Body: { hidden?: boolean; tz?: string } }>(
    "/api/friends/profile",
    { schema: body({ hidden: { type: "boolean" }, tz: str(1, 64) }, []) },
    async (req) => {
      const u = needUser(req);
      if (req.body.tz !== undefined) {
        if (!validTz(req.body.tz)) throw new HttpError(400, "Неизвестный часовой пояс");
        social.setTz(u.id, req.body.tz);
      }
      if (req.body.hidden !== undefined) social.setHidden(u.id, req.body.hidden);
      return { ok: true, hidden: social.profile(u.id).hidden };
    },
  );

  /* ---------- Rooms ---------- */
  const viewer = (req: FastifyRequest) => {
    const u = needUser(req);
    return { id: u.id, isAdmin: u.isAdmin };
  };
  const roomName = str(1, 60);
  app.get("/api/rooms", async (req) => {
    const v = viewer(req);
    return { rooms: rooms.mine(v.id), ...(v.isAdmin ? { all: rooms.all() } : {}), limits: rooms.limits };
  });
  app.post<{ Body: { name: string } }>("/api/rooms", { ...strict, schema: body({ name: roomName }, ["name"]) }, async (req) => {
    if (!req.body.name.trim()) throw new HttpError(400, "Введите название комнаты");
    return rooms.create(viewer(req), req.body.name, now());
  });
  // which room a link leads to; works signed out, so the sign-up form can say where the person is going
  app.get<{ Querystring: { code: string } }>(
    "/api/rooms/preview",
    { ...strict, schema: { querystring: { type: "object", required: ["code"], properties: { code: str(4, 32) } } } },
    async (req) => {
      const p = rooms.preview(req.query.code);
      if (!p) throw new HttpError(404, "Ссылка на комнату недействительна");
      return p;
    },
  );
  app.post<{ Body: { code: string } }>("/api/rooms/join", { ...strict, schema: body({ code: str(4, 32) }, ["code"]) }, async (req) =>
    rooms.joinByCode(req.body.code, needUser(req).id, now()),
  );
  app.get<{ Params: { id: string } }>("/api/rooms/:id", async (req) =>
    rooms.view(req.params.id, viewer(req), (code) => `${origin(req)}/#room=${code}`),
  );
  app.post<{ Params: { id: string }; Body: { name: string } }>("/api/rooms/:id/rename", { schema: body({ name: roomName }, ["name"]) }, async (req) => {
    if (!req.body.name.trim()) throw new HttpError(400, "Введите название комнаты");
    rooms.rename(req.params.id, viewer(req), req.body.name);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/rooms/:id/link", async (req) => {
    rooms.newLink(req.params.id, viewer(req));
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { id: string } }>("/api/rooms/:id/kick", { schema: idBody }, async (req) => {
    rooms.kick(req.params.id, viewer(req), req.body.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/rooms/:id/leave", async (req) => {
    rooms.leave(req.params.id, needUser(req).id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/rooms/:id/delete", async (req) => {
    rooms.remove(req.params.id, viewer(req));
    return { ok: true };
  });
  // the room's rating for the last 7 days; people who hide their progress show no numbers
  app.get<{ Params: { id: string } }>("/api/rooms/:id/board", async (req) => {
    const v = viewer(req);
    rooms.access(req.params.id, v);
    const rows = rooms.memberIds(req.params.id).map((m) => {
      const me = m.id === v.id;
      const hidden = !me && social.profile(m.id).hidden;
      return { id: m.id, login: m.login, me, hidden, stats: hidden ? null : social.stats(m.id, now()) };
    });
    rows.sort((a, b) => (b.stats?.points7 ?? -1) - (a.stats?.points7 ?? -1) || a.login.localeCompare(b.login));
    return { days: 7, rows };
  });
  app.get<{ Params: { id: string }; Querystring: { after?: number } }>(
    "/api/rooms/:id/messages",
    { schema: { querystring: { type: "object", properties: { after: { type: "integer", minimum: 0 } } } } },
    async (req) => ({ messages: rooms.messages(req.params.id, viewer(req), req.query.after || undefined) }),
  );
  app.post<{ Params: { id: string }; Body: { text: string } }>(
    "/api/rooms/:id/messages",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } }, schema: body({ text: str(1, MAX_MESSAGE * 2) }, ["text"]) },
    async (req) => ({ message: rooms.post(req.params.id, viewer(req), req.body.text, now()) }),
  );
  app.post<{ Params: { id: string; mid: string } }>("/api/rooms/:id/messages/:mid/delete", async (req) => {
    rooms.deleteMessage(req.params.id, viewer(req), Number(req.params.mid));
    return { ok: true };
  });

  /* ---------- Shared decks in rooms ---------- */
  // members read, propose and vote; the server admin can look and remove a deck, but not vote
  const inRoom = (req: FastifyRequest, roomId: string, needMember = false) => {
    const v = viewer(req);
    const a = rooms.access(roomId, v);
    if (needMember && !a.member) throw new HttpError(403, "Это могут делать только участники комнаты");
    return { v, ...a, who: { id: v.id, manage: a.manage } };
  };
  const cardSchema = {
    type: "object", additionalProperties: false, required: ["word"],
    properties: { word: str(1, 500), translation: str(0, 2000), ipa: str(0, 2000), pos: str(0, 2000), example: str(0, 2000), note: str(0, 2000), wrong: str(0, 2000) },
  };
  // the people a deck is for; null = everyone in the room
  const audience = { type: ["array", "null"], maxItems: 500, items: str(1, 64) };
  app.get<{ Params: { id: string } }>("/api/rooms/:id/decks", async (req) => {
    const { who } = inRoom(req, req.params.id);
    return { decks: shared.list(req.params.id, who, now()) };
  });
  app.post<{ Params: { id: string }; Body: { decks: string[]; for: string[] | null } }>(
    "/api/rooms/:id/decks/access",
    { schema: body({ decks: { type: "array", minItems: 1, maxItems: 100, items: str(1, 64) }, for: audience }, ["decks", "for"]) },
    async (req) => {
      const { who } = inRoom(req, req.params.id);
      shared.setAccess(req.params.id, req.body.decks, req.body.for, who);
      return { ok: true };
    },
  );
  app.post<{ Params: { id: string }; Body: { name: string; lang?: string; kind?: string; cards: Record<string, unknown>[]; for?: string[] | null } }>(
    "/api/rooms/:id/decks",
    {
      bodyLimit: 8 * 1024 * 1024,
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: body({ name: str(1, 200), lang: str(0, 20), kind: str(0, 20), cards: { type: "array", minItems: 1, maxItems: MAX_CARDS, items: cardSchema }, for: audience }, ["name", "cards"]),
    },
    async (req) => {
      const { v, manage } = inRoom(req, req.params.id, true);
      if (req.body.for && !manage) throw new HttpError(403, "Выбирать, кому видна тема, может только админ комнаты");
      return shared.add(req.params.id, v.id, req.body, now());
    },
  );
  app.get<{ Params: { id: string; deck: string } }>("/api/rooms/:id/decks/:deck", async (req) => {
    const { who } = inRoom(req, req.params.id);
    return shared.view(req.params.id, req.params.deck, who, now());
  });
  app.get<{ Params: { id: string; deck: string } }>("/api/rooms/:id/decks/:deck/changes", async (req) => {
    const { who } = inRoom(req, req.params.id);
    return shared.changes(req.params.id, req.params.deck, who, now());
  });
  // test results: people who hide their progress are seen only by themselves, like in the rating
  app.get<{ Params: { id: string; deck: string } }>("/api/rooms/:id/decks/:deck/results", async (req) => {
    const { v, who } = inRoom(req, req.params.id);
    const rows = shared.results(req.params.id, req.params.deck, who).map((r) => ({ ...r, me: r.id === v.id }));
    return { rows: rows.filter((r) => r.me || !social.profile(r.id).hidden) };
  });
  app.post<{ Params: { id: string; deck: string }; Body: { right: number; total: number } }>(
    "/api/rooms/:id/decks/:deck/results",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: body({ right: { type: "integer", minimum: 0, maximum: MAX_CARDS }, total: { type: "integer", minimum: 1, maximum: MAX_CARDS } }, ["right", "total"]),
    },
    async (req) => {
      const { who } = inRoom(req, req.params.id, true);
      shared.saveResult(req.params.id, req.params.deck, who, req.body.right, req.body.total, now());
      return { ok: true };
    },
  );
  app.post<{ Params: { id: string; deck: string } }>("/api/rooms/:id/decks/:deck/delete", async (req) => {
    const { who } = inRoom(req, req.params.id);
    shared.remove(req.params.id, req.params.deck, who);
    return { ok: true };
  });
  app.post<{ Params: { id: string; deck: string }; Body: { action: "add" | "edit" | "delete"; cardId?: string; card?: Record<string, unknown> } }>(
    "/api/rooms/:id/decks/:deck/proposals",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: body({ action: { type: "string", enum: ["add", "edit", "delete"] }, cardId: str(1, 64), card: cardSchema }, ["action"]),
    },
    async (req) => {
      const { who, room } = inRoom(req, req.params.id, true);
      return shared.propose(req.params.id, req.params.deck, { ...who, isRoomAdmin: room.owner_id === who.id }, req.body, now());
    },
  );
  app.post<{ Params: { id: string; pid: string }; Body: { yes: boolean } }>(
    "/api/rooms/:id/proposals/:pid/vote",
    { schema: body({ yes: { type: "boolean" } }, ["yes"]) },
    async (req) => {
      const { who } = inRoom(req, req.params.id, true);
      return shared.vote(req.params.id, Number(req.params.pid), who, req.body.yes, now());
    },
  );
  app.post<{ Params: { id: string; pid: string } }>("/api/rooms/:id/proposals/:pid/withdraw", async (req) => {
    const { who } = inRoom(req, req.params.id, true);
    shared.withdraw(req.params.id, Number(req.params.pid), who, now());
    return { ok: true };
  });

  /* ---------- Media ---------- */
  app.post<{ Body: { hashes: string[] } }>(
    "/api/media/missing",
    { schema: { body: { type: "object", additionalProperties: false, required: ["hashes"], properties: { hashes: { type: "array", maxItems: 1000, items: str(64, 64) } } } } },
    async (req) => ({ missing: media.missing(needUser(req).id, req.body.hashes) }),
  );

  app.put<{ Params: { hash: string }; Body: Buffer }>("/api/media/:hash", { bodyLimit: MEDIA_MAX_BYTES }, async (req) => {
    const u = needUser(req);
    if (!isHash(req.params.hash) || !Buffer.isBuffer(req.body)) throw new HttpError(400, "Некорректный файл");
    const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    const res = media.put(u.id, req.params.hash, type, req.body, now());
    if (res === "bad-type") throw new HttpError(415, "Можно загружать только картинки (JPEG, PNG, GIF, WebP) и звук");
    if (res === "bad-hash") throw new HttpError(400, "Файл повреждён при передаче");
    if (res === "quota") throw new HttpError(413, `Превышен лимит места: ${Math.round(cfg.mediaQuotaBytes / 1048576)} МБ на аккаунт`);
    return { ok: true };
  });

  app.get<{ Params: { hash: string } }>("/api/media/:hash", async (req, reply) => {
    const u = needUser(req);
    const f = media.get(u.id, req.params.hash);
    if (!f || !MEDIA_TYPES.has(f.type)) throw new HttpError(404, "Файл не найден");
    reply
      .header("Content-Type", f.type)
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .header("Content-Disposition", "inline")
      .header("Cache-Control", "private, max-age=31536000, immutable");
    return reply.send(fs.createReadStream(f.path));
  });

  /* ---------- Reminders ---------- */
  app.get("/api/push/key", async (req) => {
    needUser(req);
    return { key: push.publicKey };
  });

  const subSchema = {
    type: "object", additionalProperties: false, required: ["endpoint", "keys"],
    properties: {
      endpoint: { type: "string", pattern: "^https://", maxLength: 1000 },
      expirationTime: { type: ["number", "null"] },
      keys: { type: "object", additionalProperties: false, required: ["p256dh", "auth"], properties: { p256dh: str(10, 200), auth: str(10, 100) } },
    },
  };
  app.post<{ Body: { sub: PushSub; time: string; tz: string } }>(
    "/api/push/subscribe",
    { schema: body({ sub: subSchema, time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" }, tz: str(1, 64) }, ["sub", "time", "tz"]) },
    async (req) => {
      const u = needUser(req);
      if (!validTz(req.body.tz)) throw new HttpError(400, "Неизвестный часовой пояс");
      push.subscribe(u.id, req.body.sub, req.body.time, req.body.tz, now());
      return { ok: true };
    },
  );
  app.post<{ Body: { endpoint: string } }>("/api/push/unsubscribe", { schema: body({ endpoint: str(1, 1000) }, ["endpoint"]) }, async (req) => {
    push.unsubscribe(needUser(req).id, req.body.endpoint);
    return { ok: true };
  });
  app.post("/api/push/test", { ...strict }, async (req) => ({ sent: await push.test(needUser(req).id) }));
  app.decorate("pushTick", (t: number) => push.tick(t));

  /* ---------- Admin ---------- */
  app.get("/api/admin/users", async (req) => {
    needAdmin(req);
    return { users: repo.listUsers() };
  });

  // everyone with their study numbers; one person in detail
  app.get("/api/admin/people", async (req) => {
    needAdmin(req);
    return { people: people.list(now()) };
  });
  app.get<{ Params: { id: string } }>("/api/admin/people/:id", async (req) => {
    needAdmin(req);
    const p = people.one(req.params.id, now());
    if (!p) throw new HttpError(404, "Пользователь не найден");
    return p;
  });

  app.delete<{ Params: { id: string } }>("/api/admin/users/:id", async (req) => {
    const me = needAdmin(req);
    if (req.params.id === me.id) throw new HttpError(400, "Нельзя удалить свой аккаунт");
    if (!repo.deleteUser(req.params.id)) throw new HttpError(404, "Пользователь не найден");
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/admin/users/:id/reset-link", async (req) => {
    needAdmin(req);
    if (!repo.findById(req.params.id)) throw new HttpError(404, "Пользователь не найден");
    const token = repo.createReset(req.params.id, RESET_HOURS, now());
    // the token goes after "#": browsers never send that part to servers or proxies, so it stays out of logs
    return { url: `${origin(req)}/#reset=${token}`, expiresAt: now() + RESET_HOURS * 3_600_000 };
  });

  app.get("/api/admin/invites", async (req) => {
    needAdmin(req);
    return { invites: repo.listInvites() };
  });

  app.post("/api/admin/invites", async (req) => {
    const me = needAdmin(req);
    const inv = repo.createInvite(me.id, INVITE_DAYS, now());
    return { ...inv, url: `${origin(req)}/#invite=${inv.code}` };
  });

  app.delete<{ Params: { code: string } }>("/api/admin/invites/:code", async (req) => {
    needAdmin(req);
    if (!repo.deleteInvite(req.params.code)) throw new HttpError(404, "Код не найден или уже использован");
    return { ok: true };
  });

  /* ---------- The site itself ---------- */
  const index = path.join(cfg.webDir, "index.html");
  if (fs.existsSync(index)) {
    await app.register(fastifyStatic, {
      root: cfg.webDir,
      // wildcard: files are looked up on each request, so a rebuild is served without restarting
      wildcard: true,
      setHeaders(res, file) {
        const name = path.basename(file);
        if (file.includes(`${path.sep}assets${path.sep}`)) res.header("Cache-Control", "public, max-age=31536000, immutable");
        else if (name === "sw.js" || name === "index.html") res.header("Cache-Control", "no-cache");
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    // app routes like /decks get the page; a missing file (/assets/x.js, /icon.png) is a real 404
    const pathOnly = req.url.split("?")[0];
    const looksLikeFile = /\.[a-z0-9]{1,8}$/i.test(pathOnly) || pathOnly.startsWith("/assets/");
    if (req.method === "GET" && !req.url.startsWith("/api/") && !looksLikeFile && fs.existsSync(index)) {
      return reply.header("Cache-Control", "no-cache").type("text/html").sendFile("index.html");
    }
    return reply.code(404).send({ error: "Не найдено" });
  });

  app.decorate("purgeDictCache", (t: number) => dict.purge(t));
  app.decorate("collectMediaGarbage", (t: number) => media.collectGarbage(t));
  return app;
}
