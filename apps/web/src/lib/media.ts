import { db } from "./db";
import { api, serverFetch } from "./api";

// Pictures and recordings stored on the device as blobs, referenced from cards as "media:<sha256>".
// They are uploaded to the own server during sync and fetched on other devices when first shown.

export interface MediaRow {
  id: string;
  type: string;
  blob: Blob;
  size: number;
  /** 1 once the server has it */
  uploaded: number;
}

const EXT: Record<string, string> = {
  mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", webm: "audio/webm", flac: "audio/flac",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
};
/** Type by file extension; unknown or unsafe kinds (e.g. SVG) are not imported. */
export const mimeFromName = (name: string) => EXT[name.split(".").pop()?.toLowerCase() ?? ""];

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const MEDIA_MAX_BYTES = 5 * 1024 * 1024;

/** Prepares a file for storing (hash computed); undefined when unsuitable. Store it in the same transaction as the cards. */
export async function prepareMedia(bytes: Uint8Array, type: string): Promise<MediaRow | undefined> {
  if (!type || bytes.length === 0 || bytes.length > MEDIA_MAX_BYTES) return undefined;
  const id = await sha256Hex(bytes);
  return { id, type, blob: new Blob([bytes as BlobPart], { type }), size: bytes.length, uploaded: 0 };
}

const isHashId = (id: string) => /^[0-9a-f]{64}$/.test(id);
const urls = new Map<string, Promise<string | undefined>>();

/** A URL to show or play: dictionary links pass through; stored files come from the device or the server. */
export function mediaUrl(ref: string | undefined): Promise<string | undefined> {
  if (!ref) return Promise.resolve(undefined);
  if (!ref.startsWith("media:")) return Promise.resolve(/^https:\/\//.test(ref) ? ref : undefined);
  const id = ref.slice(6);
  if (!isHashId(id)) return Promise.resolve(undefined);
  // one lookup per file, shared by everyone who asks at the same time
  let p = urls.get(id);
  if (!p) {
    p = resolve(id).then((u) => {
      if (!u) urls.delete(id); // allow a retry later (e.g. when back online)
      return u;
    });
    urls.set(id, p);
  }
  return p;
}

async function resolve(id: string): Promise<string | undefined> {
  let row = await db.media.get(id);
  if (!row) {
    try {
      const res = await serverFetch(`/api/media/${id}`, { credentials: "same-origin" });
      if (!res.ok) return undefined;
      const blob = await res.blob();
      row = { id, type: blob.type, blob, size: blob.size, uploaded: 1 };
      await db.media.put(row);
    } catch {
      return undefined;
    }
  }
  return URL.createObjectURL(row.blob);
}

/** Sends files the server doesn't have yet. Called after each sync. */
export async function uploadPendingMedia(): Promise<void> {
  const pending = await db.media.where("uploaded").equals(0).toArray();
  for (let i = 0; i < pending.length; i += 200) {
    const batch = pending.slice(i, i + 200);
    const { missing } = await api<{ missing: string[] }>("/api/media/missing", { body: { hashes: batch.map((m) => m.id) } });
    const need = new Set(missing);
    for (const m of batch) {
      if (need.has(m.id)) {
        const res = await serverFetch(`/api/media/${m.id}`, { method: "PUT", credentials: "same-origin", headers: { "content-type": m.type }, body: m.blob });
        if (res.status === 413) return; // account quota reached: stop, try again later
        if (!res.ok) continue;
      }
      await db.media.update(m.id, { uploaded: 1 });
    }
  }
}
