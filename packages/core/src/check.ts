import { fromBaseUnits } from "@ambit-xyz/mandate";
import type { ChainId } from "./chain.js";
import { periodWindow } from "./period.js";
import type { OnChainMandate } from "./types.js";

/** A payment the agent is about to sign. `asset` is the asset's contract, `amount` base units. */
export type PaymentRequest = { network: ChainId; asset: string; to: string; amount: bigint };

/** Why the pre-check refuses a payment. */
export type CheckReason =
  | "ruleNotFound"
  | "networkMismatch"
  | "assetMismatch"
  | "expired"
  | "incomplete"
  | "hashMismatch"
  | "payeeNotAllowed"
  | "amountNotPositive"
  | "amountAboveCap"
  | "periodCapReached"
  | "periodHistoryFull";

/**
 * What the mandate still allows, in base units. `period` is null when the mandate has no period
 * cap. `periodResetsAt` is the position, in the period's unit, at which the oldest payment in the
 * window leaves it and frees its amount; null when the window is empty. When the mandate allows
 * nothing (missing, ended or incomplete) both amounts are zero and `periodResetsAt` is null.
 */
export type Remaining = {
  perPayment: bigint;
  period: bigint | null;
  periodResetsAt: number | null;
};

export type CheckResult =
  | { ok: true; ruleRef: string; remaining: Remaining }
  | { ok: false; reason: CheckReason; ruleRef: string | null; remaining: Remaining };

export type CheckInput = {
  /** The mandate rule as the chain holds it, or null if it is not on the chain. */
  mandate: OnChainMandate | null;
  payment: PaymentRequest;
  /** The position the payment is expected to run at: the next one, not the last closed one. */
  position: number;
  /** Hash of the mandate file the agent holds, if any. */
  localHash?: string;
};

const NOTHING: Remaining = { perPayment: 0n, period: 0n, periodResetsAt: null };

/** Whether the mandate has ended for a payment at `position`. The end position itself is valid. */
export const isExpiredAt = (m: OnChainMandate, position: number): boolean =>
  m.validUntil !== null && m.validUntil.position < position;

/**
 * A mandate that still lets `agent` pay in `asset` at `position`, if any. Ambit allows one such
 * mandate per agent and asset, so a second one is refused before it is installed. An incomplete
 * mandate counts: the chain still lets the agent pay with it.
 */
export const findDuplicateAgent = (
  mandates: readonly OnChainMandate[],
  agent: string,
  asset: string,
  position: number,
): OnChainMandate | undefined =>
  mandates.find(
    (m) => m.agents.includes(agent) && m.asset.contract === asset && !isExpiredAt(m, position),
  );

/**
 * Would the chain accept this payment? The checks run in the order the chain runs them, and the
 * first failure wins. Pure: the caller reads the mandate and the position.
 *
 * It explains refusals and saves fees. It is never the security boundary: the chain checks again.
 * It is stricter than the chain in two places: a mandate whose local file is out of date
 * (`hashMismatch`), and one without its period cap (`incomplete`), which the chain would let pay
 * without a period limit.
 */
export const preCheck = ({ mandate: m, payment, position, localHash }: CheckInput): CheckResult => {
  if (!m) return { ok: false, reason: "ruleNotFound", ruleRef: null, remaining: NOTHING };
  const refuse = (reason: CheckReason, remaining = left(m, position)): CheckResult => ({
    ok: false,
    reason,
    ruleRef: m.ruleRef,
    remaining,
  });

  if (payment.network !== m.chain) return refuse("networkMismatch");
  if (payment.asset !== m.asset.contract) return refuse("assetMismatch");
  if (isExpiredAt(m, position)) return refuse("expired", NOTHING);
  if (m.installState === "incomplete" || m.period === null) return refuse("incomplete", NOTHING);
  if (localHash !== undefined && localHash !== m.mandateHash) return refuse("hashMismatch");
  if (!m.payees.includes(payment.to)) return refuse("payeeNotAllowed");
  if (payment.amount <= 0n) return refuse("amountNotPositive");
  if (payment.amount > m.maxPerPayment) return refuse("amountAboveCap");
  // The window the payment itself will see, so the answer matches the chain's at that position.
  const window = periodWindow(m.period, position);
  if (window.spent + payment.amount > m.period.limit) return refuse("periodCapReached");
  if (m.period.maxPayments !== null && window.payments >= m.period.maxPayments) {
    return refuse("periodHistoryFull");
  }
  return { ok: true, ruleRef: m.ruleRef, remaining: left(m, position) };
};

/** What the mandate still allows for a payment at `position`. */
const left = (m: OnChainMandate, position: number): Remaining => {
  if (!m.period) return { perPayment: m.maxPerPayment, period: null, periodResetsAt: null };
  const window = periodWindow(m.period, position);
  return {
    perPayment: m.maxPerPayment,
    period: max0(m.period.limit - window.spent),
    periodResetsAt: window.resetsAt,
  };
};

const max0 = (v: bigint) => (v < 0n ? 0n : v);

/** The result in one plain sentence, for the agent, the CLI and the evidence log. */
export const explainCheck = (
  result: CheckResult,
  mandate: OnChainMandate | null,
  payment: PaymentRequest,
): string => {
  if (!mandate) return "No mandate rule: it was revoked, or never installed on this account.";
  const { symbol } = mandate.asset;
  const amount = (v: bigint) => `${fromBaseUnits(v, mandate.decimals)} ${symbol}`;
  const r = result.remaining;
  const freesUp =
    r.periodResetsAt === null
      ? ""
      : ` More frees up at ${mandate.period?.lengthUnit ?? "position"} ${r.periodResetsAt}.`;
  if (result.ok) {
    return (
      `Allowed: ${amount(payment.amount)} to ${payment.to}. ` +
      `${amount((r.period ?? 0n) - payment.amount)} left in this period after it.`
    );
  }
  switch (result.reason) {
    case "ruleNotFound":
      return "No mandate rule: it was revoked, or never installed on this account.";
    case "networkMismatch":
      return `The payment is on ${payment.network}, the mandate on ${mandate.chain}.`;
    case "assetMismatch":
      return `The payment is in ${payment.asset}, the mandate only allows ${symbol} (${mandate.asset.contract}).`;
    case "expired":
      return "The mandate has ended.";
    case "incomplete":
      return "The mandate is missing its period cap, so it is not used. The owner should revoke it and create it again.";
    case "hashMismatch":
      return "The mandate on the chain is not the one in the local file: the file is out of date.";
    case "payeeNotAllowed":
      return `${payment.to} is not an allowed payee of this mandate.`;
    case "amountNotPositive":
      return "The amount must be more than 0.";
    case "amountAboveCap":
      return `Over the cap per payment: at most ${amount(r.perPayment)} per payment.`;
    case "periodCapReached":
      return `Over the cap per period: ${amount(r.period ?? 0n)} left in this period.${freesUp}`;
    case "periodHistoryFull":
      return `This period already holds ${mandate.period?.maxPayments} payments, the most the chain keeps.${freesUp}`;
  }
};
