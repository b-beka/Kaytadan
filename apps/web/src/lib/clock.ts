import { makeClock } from "@kaytadan/core";

const KEY = "kaytadan-clock";

/** Sync stamps for updatedAt / ft. Never goes backwards; catches up with stamps from other devices. */
export const clock = makeClock(
  () => {
    try {
      return Number(localStorage.getItem(KEY)) || 0;
    } catch {
      return 0;
    }
  },
  (t) => {
    try {
      localStorage.setItem(KEY, String(t));
    } catch {
      /* storage unavailable: the clock still works for this session */
    }
  },
);
export const stamp = () => clock.now();

/** Length limits that keep every record well under the server's size cap. */
export const LIMITS = { word: 500, text: 2000, deckName: 200 };
export const clip = (s: string | undefined, max: number) => (s && s.length > max ? s.slice(0, max) : s);
