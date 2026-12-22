// Installing the app from the browser and picking up new versions.

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: InstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Re-render hook target: called when install or update availability changes. */
export function onPwaChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const isStandalone = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const canInstall = () => !!deferred;
export const updateReady = () => !!waitingWorker;

export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const e = deferred;
  deferred = null;
  emit();
  await e.prompt();
  return (await e.userChoice).outcome === "accepted";
}

/** Switches to the waiting version and reloads once it has taken over. */
export function applyUpdate() {
  if (!waitingWorker) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  waitingWorker.postMessage("SKIP_WAITING");
}

/** Call once at start-up. */
export function initPwa() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // show our own button instead of the browser's mini-bar
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    emit();
  });
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;
  // the app has just been opened and nothing is started yet: a new version can be switched on without asking
  let idle = true;
  const busy = () => (idle = false);
  for (const e of ["pointerdown", "keydown"]) window.addEventListener(e, busy, { once: true, capture: true });
  setTimeout(busy, 15_000);
  window.addEventListener("load", async () => {
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      const track = (w: ServiceWorker | null) => {
        if (!w) return;
        const check = () => {
          // a new version is installed while an older one controls the page
          if (w.state === "installed" && navigator.serviceWorker.controller) {
            waitingWorker = w;
            if (idle) applyUpdate();
            else emit();
          }
        };
        check();
        w.addEventListener("statechange", check);
      };
      track(reg.waiting);
      reg.addEventListener("updatefound", () => track(reg.installing));
      // look for a new version when the app comes back to the foreground
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && reg.update().catch(() => {}));
    } catch {
      /* offline mode unavailable (e.g. not HTTPS) — the app still works */
    }
  });
}
