import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { DEFAULT_PREFS, DEFAULT_LOOK, sanitizeLook, stableJson, type Look, type Prefs } from "@kaytadan/core";
import { db } from "./db";
import { applyLook, loadLook } from "./look";
import { stamp } from "./clock";
import { mediaUrl } from "./media";

interface ToastState {
  msg: string;
  action?: { label: string; run: () => void };
  key: number;
}

interface Ui {
  /** ms = how long it stays; 0 keeps it until the action is used */
  toast: (msg: string, action?: { label: string; run: () => void }, ms?: number) => void;
  haptic: (ms?: number) => void;
  prefs: Prefs;
  look: Look;
  setLook: (l: Look | ((prev: Look) => Look)) => void;
}

const UiContext = createContext<Ui | null>(null);

export function useUi(): Ui {
  const v = useContext(UiContext);
  if (!v) throw new Error("useUi outside UiProvider");
  return v;
}

export function UiProvider({ children }: { children: ReactNode }) {
  const [toastState, setToastState] = useState<ToastState | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [look, setLookState] = useState<Look>(loadLook);
  const stored = useLiveQuery(() => db.kv.get("prefs"), []);
  const storedLook = useLiveQuery(() => db.kv.get("look"), []);
  const lookLocalAt = useRef(0);
  const lookTimer = useRef<number | undefined>(undefined);

  // The look is kept in localStorage for an instant first paint and in the database for sync.
  // A newer look from another device is applied here; our own pending write is never undone.
  useEffect(() => {
    if (storedLook === undefined) return;
    if (!storedLook) {
      const local = loadLook();
      if (stableJson(local) !== stableJson(DEFAULT_LOOK)) db.kv.put({ key: "look", value: local, updatedAt: 1 });
      return;
    }
    if ((storedLook.updatedAt ?? 0) <= lookLocalAt.current) return;
    const remote = sanitizeLook(storedLook.value);
    setLookState((cur) => {
      if (stableJson(cur) === stableJson(remote)) return cur;
      applyLook(remote);
      return remote;
    });
  }, [storedLook]);
  const prefs: Prefs = { ...DEFAULT_PREFS, ...((stored?.value as Partial<Prefs>) ?? {}) };

  const toast = useCallback<Ui["toast"]>((msg, action, ms = 3400) => {
    setToastState({ msg, action, key: Date.now() });
    window.clearTimeout(timer.current);
    if (ms > 0) timer.current = window.setTimeout(() => setToastState(null), ms);
  }, []);

  const haptic = (ms = 10) => {
    if (!prefs.haptics) return;
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* not supported */
    }
  };

  const setLook: Ui["setLook"] = (l) =>
    setLookState((prev) => {
      const next = typeof l === "function" ? l(prev) : l;
      applyLook(next);
      const at = stamp();
      lookLocalAt.current = at;
      window.clearTimeout(lookTimer.current);
      lookTimer.current = window.setTimeout(() => db.kv.put({ key: "look", value: next, updatedAt: at }), 400);
      return next;
    });

  return (
    <UiContext.Provider value={{ toast, haptic, prefs, look, setLook }}>
      {children}
      <div className={`toast ${toastState ? "show" : ""}`} role="status" aria-live="polite">
        <span>{toastState?.msg}</span>
        {toastState?.action && (
          <button
            onClick={() => {
              toastState.action?.run();
              setToastState(null);
            }}
          >
            {toastState.action.label}
          </button>
        )}
      </div>
    </UiContext.Provider>
  );
}

/** Plays the dictionary recording when there is one, otherwise the device's speech synthesis. */
export function playWord(word: string, lang: string, audioUrl?: string) {
  if (!audioUrl) return speak(word, lang);
  mediaUrl(audioUrl)
    .then((url) => (url ? new Audio(url).play() : Promise.reject()))
    .catch(() => speak(word, lang));
}

export function speak(text: string, lang: string) {
  try {
    const u = new SpeechSynthesisUtterance(text.replace(/^to /, ""));
    u.lang = lang;
    u.rate = 0.9;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch {
    /* speech not available */
  }
}

/** Exam questions and answers are sentences, not words: they get smaller text and keep their line breaks. */
export const isLong = (t: string | undefined, max: number) => !!t && (t.length > max || t.includes("\n"));

export const plural = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11
    ? one
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)
      ? few
      : many;
