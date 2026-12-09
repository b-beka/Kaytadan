import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { useAccount } from "./account";
import { useUi } from "./ui";

/** The AI's verdict on a typed answer that didn't match letter by letter. */
export interface Meaning {
  ok: boolean;
  why: string;
}

// asked once per page load; a failed request is asked again next time
let status: Promise<boolean> | null = null;
const memo = new Map<string, Meaning>();
/** a check is waited for during study, so it gives up after a few seconds */
const WAIT_MS = 12_000;

/**
 * Meaning check through the own server's AI: a synonym or another translation still counts.
 * `check` returns null when it can't help (offline, not signed in, AI not set up, switched off, slow) —
 * then the usual letter-by-letter verdict stands.
 */
export function useMeaningCheck() {
  const { user, server } = useAccount();
  const { prefs } = useUi();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!user || server !== "online") return setAvailable(false);
    status ??= api<{ ready: boolean }>("/api/ai/status").then(
      (s) => s.ready,
      () => {
        status = null;
        return false;
      },
    );
    let alive = true;
    status.then((r) => alive && setAvailable(r));
    return () => {
      alive = false;
    };
  }, [user, server]);

  const on = available && prefs.meaningCheck;
  const check = useCallback(
    async (q: string, expected: string, given: string): Promise<Meaning | null> => {
      if (!on || !given.trim()) return null;
      const body = { q: q.trim().slice(0, 500), expected: expected.trim().slice(0, 500), given: given.trim().slice(0, 300) };
      const key = JSON.stringify(body).toLowerCase();
      const hit = memo.get(key);
      if (hit) return hit;
      try {
        const r = await Promise.race([
          api<Meaning>("/api/ai/check", { body }),
          new Promise<never>((_, no) => setTimeout(() => no(new Error("slow")), WAIT_MS)),
        ]);
        memo.set(key, r);
        return r;
      } catch {
        return null;
      }
    },
    [on],
  );
  return { available, on, check };
}
