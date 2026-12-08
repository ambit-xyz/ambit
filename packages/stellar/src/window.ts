// The stock spending limit (OpenZeppelin v0.8.0) keeps every payment of the rule with its ledger.
// When a payment runs at ledger L it first drops the entries with `ledger <= L - period`, then
// refuses if the rest plus the new amount is above the limit, or if 815 entries remain. It drops
// entries only then, so its cached total can still count old ones: the window is computed here.

/** Entries the stock spending limit keeps per window. */
export const MAX_HISTORY_ENTRIES = 815;

export type HistoryEntry = { amount: bigint; ledger: number };

/** The window a payment running at `ledger` would see. */
export const periodWindow = (history: readonly HistoryEntry[], ledger: number, period: number) => {
  const cutoff = Math.max(0, ledger - period);
  const inside = history.filter((entry) => entry.ledger > cutoff);
  const oldest = inside.reduce<number | null>(
    (min, entry) => (min === null || entry.ledger < min ? entry.ledger : min),
    null,
  );
  return {
    spent: inside.reduce((sum, entry) => sum + entry.amount, 0n),
    payments: inside.length,
    // The first ledger at which the oldest entry is dropped.
    resetsAt: oldest === null ? null : oldest + period,
  };
};
