import { useEffect, useState } from "react";

/** The disappearing timers Core offers (ADR-0318), in seconds: 5 minutes, 1 hour, 8 hours, 1 day, 1 week, 4 weeks. */
export const DISAPPEAR_TIMERS_S: readonly number[] = [300, 3_600, 28_800, 86_400, 604_800, 2_419_200];

/** The longest wait between re-checks: a timer far ahead is checked again later rather than scheduled once. */
const MAX_WAIT_MS = 60 * 60 * 1000;

/**
 * The items still to show (ADR-0318): an item whose `expiresAt` has passed is hidden at once, without waiting for Core's
 * next batch to delete it, and the view re-renders when the next one is due.
 */
export function useUnexpired<T extends { readonly expiresAt?: number }>(items: readonly T[], now: () => number = Date.now): readonly T[] {
  const [, setTick] = useState(0);
  const at = now();
  const next = items.reduce((min, i) => (i.expiresAt !== undefined && i.expiresAt > at && i.expiresAt < min ? i.expiresAt : min), Infinity);
  useEffect(() => {
    if (next === Infinity) return;
    const t = setTimeout(() => { setTick((n) => n + 1); }, Math.min(next - at, MAX_WAIT_MS) + 1);
    return () => { clearTimeout(t); };
  }, [next, at]);
  return items.some((i) => i.expiresAt !== undefined && i.expiresAt <= at) ? items.filter((i) => i.expiresAt === undefined || i.expiresAt > at) : items;
}
