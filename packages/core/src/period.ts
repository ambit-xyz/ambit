import type { Period } from "./types.js";

/** What a payment at a given position sees of the period cap. */
export type PeriodWindow = {
  /** Paid inside the window. */
  spent: bigint;
  /** Payments inside the window. */
  payments: number;
  /** When the oldest payment in the window leaves it and frees its amount, or null if none. */
  resetsAt: number | null;
};

/**
 * The window a payment at `position` sees: the entries after `position - length`. Computed from
 * the history, not from a running total, because the chain only drops old entries when a payment
 * runs. Pass the position the payment will run at, so the answer matches the chain's.
 */
export const periodWindow = (period: Pick<Period, "history" | "length">, position: number) => {
  const cutoff = position - period.length;
  const inside = period.history.filter((entry) => entry.position > cutoff);
  const oldest = inside.reduce<number | null>(
    (min, entry) => (min === null || entry.position < min ? entry.position : min),
    null,
  );
  return {
    spent: inside.reduce((sum, entry) => sum + entry.amount, 0n),
    payments: inside.length,
    resetsAt: oldest === null ? null : oldest + period.length,
  } satisfies PeriodWindow;
};
