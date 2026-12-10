import { posToRu, type DictResult } from "@kaytadan/core";
import type { DB } from "./db.ts";

// Word lookup from free sources: Free Dictionary (English: transcription, audio, examples) and
// Wiktionary (many languages: part of speech, short meaning). Optionally a local AI via Ollama
// (translation, spelling and false-friend checks). Everything is cached and shared by all users.

const DAY = 86_400_000;
const FOUND_TTL = 30 * DAY;
const MISSING_TTL = 7 * DAY;
const UA = "Kaytadan/0.4 (self-hosted word-learning app)";
/** Uncached dictionary fetches one account may trigger per day; protects the laptop and upstream services. */
export const DAILY_UPSTREAM_PER_USER = 1500;
const AI_COOLDOWN_MS = 5 * 60_000;
const AI_MAX_WAITING = 4;
const LANG_NAMES: Record<string, string> = { ru: "Russian", kk: "Kazakh", en: "English", tr: "Turkish", de: "German", uk: "Ukrainian" };

export interface DictOptions {
  fetch: typeof fetch;
  ollamaUrl: string;
  ollamaModel: string | null;
}

type Part = Partial<Omit<DictResult, "word" | "lang" | "sources" | "failed">>;
/** part = null means "looked, nothing there"; failed = couldn't look (outage, timeout, limit). */
interface Got {
  part: Part | null;
  failed: boolean;
}

const stripHtml = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
/** Long texts end at a whole word with "…", never in the middle of one. */
const short = (s: unknown, max = 300) => {
  if (typeof s !== "string" || !s.trim()) return undefined;
  const t = s.replace(/[\u0000-\u001f]/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1).replace(/[\s,;:.—-]*\s\S*$/, "") + "…";
};
/** "to cope with" → "cope with": dictionaries list verbs without the particle */
const headword = (w: string) => w.trim().replace(/^to\s+/i, "");

export function makeDict(db: DB, opts: DictOptions) {
  const q = {
    get: db.prepare("SELECT data, fetched_at, found FROM dict_cache WHERE key = ?"),
    put: db.prepare("INSERT OR REPLACE INTO dict_cache (key, data, fetched_at, found) VALUES (?, ?, ?, ?)"),
    purge: db.prepare("DELETE FROM dict_cache WHERE fetched_at < ?"),
  };

  // per-account daily budget of uncached fetches
  const budget = new Map<string, { day: number; n: number }>();
  const spend = (userId: string, now: number): boolean => {
    const day = Math.floor(now / DAY);
    const b = budget.get(userId);
    if (!b || b.day !== day) {
      budget.set(userId, { day, n: 1 });
      return true;
    }
    if (b.n >= DAILY_UPSTREAM_PER_USER) return false;
    b.n++;
    return true;
  };

  async function cached(key: string, now: number, userId: string, load: () => Promise<Part | null>): Promise<Got> {
    const row = q.get.get(key) as { data: string; fetched_at: number; found: number } | undefined;
    const old = row?.found ? (JSON.parse(row.data) as Part) : null;
    if (row && now - row.fetched_at < (row.found ? FOUND_TTL : MISSING_TTL)) return { part: old, failed: false };
    if (!spend(userId, now)) return { part: old, failed: !old };
    try {
      const part = await load();
      q.put.run(key, JSON.stringify(part ?? {}), now, part ? 1 : 0);
      return { part, failed: false };
    } catch {
      // outage or timeout: never cache it; an old answer is better than nothing
      return { part: old, failed: !old };
    }
  }

  // The local AI is slow: one request at a time, a short queue, and a pause after a failure.
  let aiActive = false;
  const aiWaiting: (() => void)[] = [];
  let aiDownUntil = 0;
  async function aiSlot<T>(fn: () => Promise<T>, now: number): Promise<T> {
    if (now < aiDownUntil) throw new Error("ai cooling down");
    if (aiActive) {
      if (aiWaiting.length >= AI_MAX_WAITING) throw new Error("ai busy");
      await new Promise<void>((r) => aiWaiting.push(r));
    }
    aiActive = true;
    try {
      return await fn();
    } catch (e) {
      aiDownUntil = now + AI_COOLDOWN_MS;
      throw e;
    } finally {
      aiActive = false;
      aiWaiting.shift()?.();
    }
  }

  async function getJson(url: string, init: RequestInit = {}, timeoutMs = 6000): Promise<unknown | null> {
    const res = await opts.fetch(url, { ...init, headers: { "user-agent": UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function freeDictionary(word: string): Promise<Part | null> {
    const data = (await getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`)) as
      | { phonetic?: string; phonetics?: { text?: string; audio?: string }[]; meanings?: { partOfSpeech?: string; definitions?: { definition?: string; example?: string }[] }[] }[]
      | null;
    if (!Array.isArray(data) || !data.length) return null;
    const phonetics = data.flatMap((e) => e.phonetics ?? []);
    const meanings = data.flatMap((e) => e.meanings ?? []);
    const defs = meanings.flatMap((m) => m.definitions ?? []);
    const audio = phonetics.find((p) => p.audio?.includes("-us."))?.audio || phonetics.find((p) => p.audio)?.audio;
    return {
      ipa: short(data.find((e) => e.phonetic)?.phonetic ?? phonetics.find((p) => p.text)?.text, 80),
      audioUrl: audio && /^https:\/\//.test(audio) ? audio : undefined,
      pos: posToRu(meanings[0]?.partOfSpeech),
      example: short(defs.find((d) => d.example)?.example),
      meaning: short(defs[0]?.definition, 200),
    };
  }

  async function wiktionary(word: string, lang: string): Promise<Part | null> {
    const data = (await getJson(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`)) as Record<
      string,
      { partOfSpeech?: string; definitions?: { definition?: string; examples?: string[]; parsedExamples?: { example?: string }[] }[] }[]
    > | null;
    const entries = data?.[lang];
    if (!entries?.length) return null;
    const defs = entries.flatMap((e) => e.definitions ?? []).filter((d) => d.definition && stripHtml(d.definition));
    const ex = defs.map((d) => d.parsedExamples?.[0]?.example ?? d.examples?.[0]).find(Boolean);
    return {
      pos: posToRu(entries[0].partOfSpeech),
      meaning: short(defs[0] ? stripHtml(defs[0].definition!) : undefined, 200),
      example: ex ? short(stripHtml(ex)) : undefined,
    };
  }

  async function ai(word: string, lang: string, to: string, tr: string | undefined): Promise<Part | null> {
    if (!opts.ollamaModel) return null;
    const toName = LANG_NAMES[to] ?? to;
    const prompt = [
      `You help a language learner. Word or phrase: ${JSON.stringify(word)} (language code: ${lang}).`,
      `The learner's translation into ${toName}: ${tr ? JSON.stringify(tr) : "none"}.`,
      `Reply with JSON only, keys:`,
      `"translation": a short translation into ${toName} (1-3 variants, comma-separated);`,
      `"typo": the correct spelling if the word is misspelled, otherwise "";`,
      `"translationOk": true if the learner's translation is correct or missing, false if it is wrong;`,
      `"betterTranslation": a correct ${toName} translation when translationOk is false, otherwise "";`,
      `"falseFriend": if this word is a false friend for ${toName} speakers, a one-sentence warning in ${toName}, otherwise "".`,
    ].join("\n");
    const res = (await getJson(
      `${opts.ollamaUrl}/api/generate`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: opts.ollamaModel, prompt, format: "json", stream: false, options: { temperature: 0.2 } }) },
      45_000,
    )) as { response?: string } | null;
    let out: { translation?: unknown; typo?: unknown; translationOk?: unknown; betterTranslation?: unknown; falseFriend?: unknown };
    try {
      out = JSON.parse(res?.response ?? "{}");
    } catch {
      return null;
    }
    return {
      translation: short(out.translation, 120),
      typo: short(out.typo, 100),
      translationFix: tr && out.translationOk === false ? short(out.betterTranslation, 120) : undefined,
      falseFriend: short(out.falseFriend, 200),
    };
  }

  const none: Got = { part: null, failed: false };

  return {
    status: () => ({ dictionaries: true, ai: !!opts.ollamaModel, model: opts.ollamaModel }),
    /** The same table for other shared answers (sentences from the AI); rows live as long as dictionary ones. */
    store: (now: () => number) => ({
      get: (key: string) => (q.get.get(key) as { data: string } | undefined)?.data,
      put: (key: string, value: string) => void q.put.run(key, value, now(), 1),
    }),
    /** Drops cache rows too old to be used anyway. */
    purge: (now: number) => q.purge.run(now - FOUND_TTL),

    async lookup(rawWord: string, lang: string, to: string, tr: string | undefined, now: number, userId: string): Promise<DictResult> {
      // the key keeps letter case: Wiktionary has different entries for "May" and "may"
      const word = headword(rawWord);
      const [gfd, gwk, gai] = await Promise.all([
        lang === "en" ? cached(`fd:${word}`, now, userId, () => freeDictionary(word)) : Promise.resolve(none),
        cached(`wk:${lang}:${word}`, now, userId, () => wiktionary(word, lang)),
        opts.ollamaModel
          ? cached(`ai:${opts.ollamaModel}:${lang}:${to}:${word}:${tr ?? ""}`, now, userId, () => aiSlot(() => ai(word, lang, to, tr), now))
          : Promise.resolve(none),
      ]);
      const fd = gfd.part, wk = gwk.part, an = gai.part;
      const sources = [fd && "Free Dictionary", wk && "Wiktionary", an && `ИИ (${opts.ollamaModel})`].filter(Boolean) as string[];
      const failed = [gfd.failed && "Free Dictionary", gwk.failed && "Wiktionary", gai.failed && "ИИ"].filter(Boolean) as string[];
      return {
        failed,
        word: rawWord,
        lang,
        ipa: fd?.ipa,
        audioUrl: fd?.audioUrl,
        pos: fd?.pos ?? wk?.pos,
        example: fd?.example ?? wk?.example,
        meaning: fd?.meaning ?? wk?.meaning,
        translation: an?.translation,
        typo: an?.typo,
        translationFix: an?.translationFix,
        falseFriend: an?.falseFriend,
        sources,
      };
    },
  };
}
