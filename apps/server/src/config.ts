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
  /** other sites allowed to call the API through a proxy (comma-separated WEB_ORIGINS), e.g. the Vercel address */
  webOrigins: string[];
  /** when false, everyone except the first user needs an invite code */
  openRegistration: boolean;
  sessionDays: number;
  /** most people in one room (ROOM_MAX_MEMBERS) and rooms one person may create (ROOMS_PER_USER); the server admin has no room limit */
  roomMaxMembers: number;
  roomsPerUser: number;
  /** extra host names the server answers to (comma-separated ALLOWED_HOSTS), e.g. a LAN name */
  allowedHosts: string[];
  /** local AI for translations and checks; disabled when OLLAMA_MODEL is empty */
  ollamaUrl: string;
  ollamaModel: string | null;
  /** cloud AI with an OpenAI-compatible API (default OpenRouter, free models) that turns documents into cards and tests */
  aiUrl: string;
  aiKey: string | null;
  aiModel: string;
  aiBackupModel: string;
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
    webOrigins: (env.WEB_ORIGINS ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean),
    openRegistration: bool(env.OPEN_REGISTRATION, false),
    sessionDays: Number(env.SESSION_DAYS ?? 90),
    roomMaxMembers: Math.max(2, Number(env.ROOM_MAX_MEMBERS ?? 50)),
    roomsPerUser: Math.max(1, Number(env.ROOMS_PER_USER ?? 5)),
    ollamaUrl: (env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, ""),
    ollamaModel: env.OLLAMA_MODEL?.trim() || null,
    aiUrl: (env.AI_URL ?? "https://openrouter.ai/api/v1").replace(/\/+$/, ""),
    aiKey: env.AI_KEY?.trim() || null,
    aiModel: env.AI_MODEL?.trim() || "google/gemma-4-31b-it:free",
    aiBackupModel: env.AI_BACKUP_MODEL?.trim() || "openrouter/free",
    mediaDir: path.resolve(serverRoot, env.MEDIA_DIR ?? path.join(dataDir, "media")),
    mediaQuotaBytes: Number(env.MEDIA_QUOTA_MB ?? 500) * 1024 * 1024,
    allowedHosts: (env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
  };
}
