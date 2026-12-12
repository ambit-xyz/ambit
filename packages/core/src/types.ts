import type { Period as MandatePeriod } from "@ambit-xyz/mandate";
import type { ChainError } from "./adapter.js";
import type { ChainId } from "./chain.js";

/** `incomplete`: the period-cap policy is missing from the rule. */
export type InstallState = "complete" | "incomplete";

/** One payment the period cap holds: its amount in base units and the position it ran at. */
export type PeriodEntry = { amount: bigint; position: number };

/**
 * The period cap as the chain holds it: a rolling window of `length` positions. A payment at
 * position P counts the entries after position P - length. Amounts in base units, positions in
 * `lengthUnit`.
 *
 * The chain only drops old entries when a payment runs, so `history` can still hold entries that
 * have left the window. Use `periodWindow` for what a payment at a given position would see.
 */
export type Period = {
  limit: bigint;
  length: number;
  lengthUnit: string;
  /** Every entry the chain holds, oldest first. */
  history: PeriodEntry[];
  /** Payments the chain keeps per window, or null if it has no such limit. */
  maxPayments: number | null;
  /**
   * The period of the mandate format (`1h`, `1d`, `7d`, `30d`) that `length` stands for. The chain
   * keeps only the length, such as 720 ledgers; the chain package maps it back to the period it
   * compiles to that length. Absent when the length is none of them, as for a rule made elsewhere.
   */
  mandatePeriod?: MandatePeriod;
};

/** A mandate as a chain enforces it, in plain types that every chain package returns. */
export type OnChainMandate = {
  chain: ChainId;
  account: string;
  /** The rule's identifier on the chain, as a string. */
  ruleRef: string;
  name: string;
  /** 64 hex characters. */
  mandateHash: string;
  /** Signer public keys in the chain's address format. */
  agents: string[];
  payees: string[];
  /** From the network's asset list. */
  asset: { symbol: string; contract: string };
  /** Of that asset. */
  decimals: number;
  /** Base units. */
  maxPerPayment: bigint;
  period: Period | null;
  validUntil: { position: number; unit: string; approxTime: string | null } | null;
  installState: InstallState;
};

/**
 * Why the chain refused a payment. `ruleNotApplicable` covers three cases the chain cannot tell
 * apart: the rule has expired, the call is to another contract, or the signer is not on the rule.
 * The asset's own refusals (`insufficientBalance`, `payeeCannotReceive`, `assetFrozen`) and a
 * signature that does not verify (`badSignature`) are not about the mandate.
 */
export type RefusalReason =
  | "ruleNotFound"
  | "ruleNotApplicable"
  | "notSigner"
  | "noSigner"
  | "badSignature"
  | "malformedAuth"
  | "wrongContract"
  | "functionNotAllowed"
  | "badArgs"
  | "fromNotAccount"
  | "payeeNotAllowed"
  | "amountNotPositive"
  | "amountAboveCap"
  | "periodCapReached"
  | "periodHistoryFull"
  | "insufficientBalance"
  | "payeeCannotReceive"
  | "assetFrozen"
  | "unknown";

/**
 * A refusal with the errors behind it: the one that names the reason, or for `unknown` every error
 * the chain raised, so the cause can still be looked up.
 */
export type Refusal = { reason: RefusalReason; errors: ChainError[] };
