import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { buildApp } from "./app.ts";
import { scheduleBackups } from "./backup.ts";
import { makeRepo } from "./repo.ts";
import { newToken } from "./crypto.ts";

const cfg = loadConfig();
fs.mkdirSync(cfg.dataDir, { recursive: true });
const db = openDb(path.join(cfg.dataDir, "kaytadan.db"));
const repo = makeRepo(db);
// Until the first account exists, creating it needs this code — so a stranger who finds the
// address first can't make themselves admin. It changes on every start.
const setupToken = repo.hasUsers() ? undefined : newToken(9);
const app = await buildApp(cfg, db, { logger: true, setupToken });

const timers = [
  scheduleBackups(db, cfg.backupDir, cfg.backupKeep, (m) => app.log.info(m)),
  setInterval(() => repo.purgeExpired(Date.now()), 3_600_000),
  setInterval(() => (app as unknown as { purgeDictCache: (t: number) => void }).purgeDictCache(Date.now()), 6 * 3_600_000),
  setInterval(() => {
    (app as unknown as { pushTick: (t: number) => Promise<number> }).pushTick(Date.now()).catch((e) => app.log.error(e));
  }, 60_000),
  setInterval(() => {
    const r = (app as unknown as { collectMediaGarbage: (t: number) => { forgotten: number; deleted: number } }).collectMediaGarbage(Date.now());
    if (r.forgotten || r.deleted) app.log.info(`media cleanup: ${r.forgotten} unused, ${r.deleted} files removed`);
  }, 24 * 3_600_000),
  // a long gap between ticks means the laptop slept; the log line helps to tell sleep from a hang
  (() => {
    let last = Date.now();
    return setInterval(() => {
      const now = Date.now();
      if (now - last > 120_000) app.log.info(`woke up: the computer slept about ${Math.round((now - last) / 60_000)} min`);
      last = now;
    }, 30_000);
  })(),
];

if (!fs.existsSync(path.join(cfg.webDir, "index.html"))) {
  app.log.warn(`site not found in ${cfg.webDir} — run "pnpm build" to serve the app; the API works anyway`);
}

const shutdown = async () => {
  timers.forEach(clearInterval);
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: cfg.port, host: cfg.host });
if (setupToken) {
  console.log(
    [
      "",
      "  Код настройки для первого аккаунта (администратора):",
      `     ${setupToken}`,
      "  Введите его в приложении: Настройки → Аккаунт → Создать аккаунт.",
      "",
    ].join("\n"),
  );
}
app.log.info(`Kaytadan: http://localhost:${cfg.port}${cfg.publicUrl ? ` · public: ${cfg.publicUrl}` : ""}`);
