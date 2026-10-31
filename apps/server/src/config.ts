import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, "..");

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  backupDir: string;
  backupKeep: number;
  /** folder with the built web app (apps/web/dist); the site is not served when it is missing */
  webDir: string;
  /** public address, e.g. https://kaytadan.example.ts.net — used in password reset links */
  publicUrl: string | null;
  /** when false, everyone except the first user needs an invite code */
  openRegistration: boolean;
  sessionDays: number;
  /** extra host names the server answers to (comma-separated ALLOWED_HOSTS), e.g. a LAN name */
  allowedHosts: string[];
  /** local AI for translations and checks; disabled when OLLAMA_MODEL is empty */
  ollamaUrl: string;
  ollamaModel: string | null;
  /** where pictures and recordings are stored, and how much each account may upload */
  mediaDir: string;
  mediaQuotaBytes: number;
}

const bool = (v: string | undefined, d: boolean) => (v === undefined ? d : /^(1|true|yes)$/i.test(v));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(serverRoot, env.DATA_DIR ?? "data");
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "127.0.0.1",
    dataDir,
    backupDir: path.resolve(serverRoot, env.BACKUP_DIR ?? path.join(dataDir, "backups")),
    backupKeep: Number(env.BACKUP_KEEP ?? 14),
    webDir: path.resolve(serverRoot, env.WEB_DIR ?? "../web/dist"),
    publicUrl: env.PUBLIC_URL?.replace(/\/+$/, "") || null,
    openRegistration: bool(env.OPEN_REGISTRATION, false),
    sessionDays: Number(env.SESSION_DAYS ?? 90),
    ollamaUrl: (env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, ""),
    ollamaModel: env.OLLAMA_MODEL?.trim() || null,
    mediaDir: path.resolve(serverRoot, env.MEDIA_DIR ?? path.join(dataDir, "media")),
    mediaQuotaBytes: Number(env.MEDIA_QUOTA_MB ?? 500) * 1024 * 1024,
    allowedHosts: (env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
  };
}
