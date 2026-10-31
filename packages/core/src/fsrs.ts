import { FSRS, Rating, State, type Card as FsrsCard } from "ts-fsrs";
import type { Grade, SrsFields } from "./types.ts";

// FSRS: a modern scheduler that models how memory fades; it usually needs fewer reviews than SM-2
// for the same recall. Learning steps (1 and 10 minutes) are the library's defaults.
// Cards studied with SM-2 carry over: stability starts from their interval, difficulty from their ease.

const DAY = 86_400_000;
const engine = new FSRS({ enable_fuzz: false, request_retention: 0.9 });
const RATING = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy] as const;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** SM-2 ease (1.3…~3) → FSRS difficulty (1…10): harder cards have lower ease. */
const difficultyFromEase = (ease: number) => clamp(5 + (2.5 - ease) * 3.3, 1, 10);
const easeFromDifficulty = (d: number) => clamp(2.5 + (5 - d) / 3.3, 1.3, 3.5);

function toFsrs(c: SrsFields): FsrsCard {
  const relearning = c.state === "learn" && c.interval > 0;
  const state = c.state === "new" ? State.New : c.state === "rev" ? State.Review : relearning ? State.Relearning : State.Learning;
  return {
    due: new Date(c.due),
    stability: c.stability ?? (c.state === "new" ? 0 : Math.max(0.5, c.interval || 0.5)),
    difficulty: c.difficulty ?? (c.state === "new" ? 0 : difficultyFromEase(c.ease)),
    scheduled_days: c.interval,
    learning_steps: c.step,
    reps: c.reps,
    lapses: c.lapses,
    state,
    last_review: c.lastReview ? new Date(c.lastReview) : c.state === "new" ? undefined : new Date(Math.max(0, c.due - c.interval * DAY)),
  };
}

export function scheduleFsrs(card: SrsFields, grade: Grade, now: number): SrsFields {
  const out = engine.next(toFsrs(card), new Date(now), RATING[grade]).card;
  const state = out.state === State.Review ? "rev" : out.state === State.New ? "new" : "learn";
  return {
    state,
    due: out.due.getTime(),
    // while relearning we keep a positive interval: that is how the app tells relearning from first learning
    interval: out.state === State.Relearning ? Math.max(1, Math.round(out.stability)) : out.scheduled_days,
    ease: easeFromDifficulty(out.difficulty),
    reps: out.reps,
    lapses: out.lapses,
    step: out.learning_steps,
    stability: out.stability,
    difficulty: out.difficulty,
    lastReview: now,
  };
}
