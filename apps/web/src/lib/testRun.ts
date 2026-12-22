/** An unfinished test, kept on this device, so leaving the page (or closing the app) doesn't lose the answers. */
import type { ChoiceQuestion } from "../components/Quiz";

export interface TestRun {
  /** the questions as they were mixed, with their options */
  order: ChoiceQuestion[];
  /** how many are answered; the next one is shown */
  i: number;
  /** mistakes: the question's place in "order" and the answer that was given */
  misses: [number, string][];
}

const key = (deckIds: string[]) => `kaytadan-test:${[...deckIds].sort().join(",")}`;

export function readRun(deckIds: string[]): TestRun | null {
  try {
    const r = JSON.parse(localStorage.getItem(key(deckIds)) ?? "null") as TestRun | null;
    return r && Array.isArray(r.order) && Array.isArray(r.misses) && r.i > 0 && r.i <= r.order.length ? r : null;
  } catch {
    return null;
  }
}

/** null: the test is finished or thrown away */
export function saveRun(deckIds: string[], run: TestRun | null) {
  try {
    if (run) localStorage.setItem(key(deckIds), JSON.stringify(run));
    else localStorage.removeItem(key(deckIds));
  } catch {
    /* no room: the test simply won't be continued */
  }
}
