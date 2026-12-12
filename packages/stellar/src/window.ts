// The stock spending limit (OpenZeppelin v0.8.0) keeps every payment of the rule with its ledger.
// When a payment runs at ledger L it first drops the entries with `ledger <= L - period`, then
// refuses if the rest plus the new amount is above the limit, or if 815 entries remain. That is
// the rolling window `periodWindow` in `@ambit-xyz/core` computes. The spending limit drops entries
// only when a payment runs, so its cached total can still count old ones: it is not used.
import type { Period } from "@ambit-xyz/core";
import { PERIOD_LEDGERS } from "./compile.js";
import type { SpendingLimitData } from "./low-level/policy.js";

/** Entries the stock spending limit keeps per window. */
export const MAX_HISTORY_ENTRIES = 815;

/** The spending limit's data as the chain-neutral period cap. Positions are ledgers. */
export const toPeriod = (data: SpendingLimitData): Period => {
  // The chain keeps only the window length. Map it back to the mandate period compiled to it.
  const mandatePeriod = (Object.keys(PERIOD_LEDGERS) as (keyof typeof PERIOD_LEDGERS)[]).find(
    (p) => PERIOD_LEDGERS[p] === data.periodLedgers,
  );
  return {
    limit: data.spendingLimit,
    length: data.periodLedgers,
    lengthUnit: "ledger",
    history: data.history.map((entry) => ({ amount: entry.amount, position: entry.ledger })),
    maxPayments: MAX_HISTORY_ENTRIES,
    ...(mandatePeriod ? { mandatePeriod } : {}),
  };
};
