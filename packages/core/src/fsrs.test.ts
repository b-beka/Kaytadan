import { describe, expect, it } from "vitest";
import { newSrs, preview, schedule } from "./srs.ts";

const T = Date.UTC(2026, 9, 31), MIN = 60_000, DAY = 86_400_000;

describe("FSRS", () => {
  it("walks a new card through learning into review", () => {
    let s = schedule(newSrs(T), 2, T, "fsrs");
    expect([s.state, s.due - T]).toEqual(["learn", 10 * MIN]);
    s = schedule(s, 2, s.due, "fsrs");
    expect(s.state).toBe("rev");
    expect(s.interval).toBeGreaterThanOrEqual(1);
    expect([s.stability! > 0, s.difficulty! > 0, s.lastReview]).toEqual([true, true, s.lastReview]);
  });
  it("carries SM-2 progress over and handles lapses", () => {
    const sm2 = { ...newSrs(T), state: "rev" as const, interval: 10, ease: 2.5, reps: 6, due: T };
    const good = schedule(sm2, 2, T, "fsrs");
    expect(good.state).toBe("rev");
    expect(good.interval).toBeGreaterThan(10);
    const again = schedule(sm2, 0, T, "fsrs");
    expect([again.state, again.lapses, again.interval >= 1]).toEqual(["learn", 1, true]);
    expect(schedule(again, 2, again.due, "fsrs").state).toBe("rev");
  });
  it("previews four increasing intervals", () => {
    const sm2 = { ...newSrs(T), state: "rev" as const, interval: 10, ease: 2.5, reps: 6, due: T };
    const p = preview(sm2, T, "fsrs");
    expect(p[0] < p[1] && p[1] < p[2] && p[2] < p[3]).toBe(true);
    expect(p[3]).toBeLessThan(400 * DAY / MIN);
  });
});
