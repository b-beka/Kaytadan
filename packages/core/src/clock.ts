/**
 * Change-time clock for sync stamps (a simple hybrid logical clock).
 * It never goes backwards and never lags behind times seen from other devices, so:
 * - a device whose clock jumped back still produces newer stamps than its earlier writes;
 * - after seeing a record from a device whose clock runs ahead, our next edit still wins.
 * Use it only for updatedAt / ft stamps — learning intervals use the real time.
 */
export function makeClock(load: () => number, save: (t: number) => void, wall: () => number = Date.now) {
  let last = load() || 0;
  return {
    now(): number {
      last = Math.max(wall(), last + 1);
      save(last);
      return last;
    },
    /** Remember a stamp seen from elsewhere (pulled records). */
    observe(t: number) {
      if (Number.isFinite(t) && t > last) {
        last = t;
        save(last);
      }
    },
    peek: () => last,
  };
}
export type Clock = ReturnType<typeof makeClock>;
