import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { DEFAULT_PREFS, type Look, type Prefs } from "@kaytadan/core";
import { db } from "./db";
import { applyLook, loadLook } from "./look";

interface ToastState {
  msg: string;
  action?: { label: string; run: () => void };
  key: number;
}

interface Ui {
  toast: (msg: string, action?: { label: string; run: () => void }) => void;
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
  const prefs: Prefs = { ...DEFAULT_PREFS, ...((stored?.value as Partial<Prefs>) ?? {}) };

  const toast = useCallback<Ui["toast"]>((msg, action) => {
    setToastState({ msg, action, key: Date.now() });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToastState(null), 3400);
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

export const plural = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11
    ? one
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)
      ? few
      : many;
