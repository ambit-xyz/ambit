import type { ChainId } from "./chain.js";

/** `incomplete`: the period-cap policy is missing from the rule. */
export type InstallState = "complete" | "incomplete";

/**
 * The period cap as the chain holds it: a rolling window of `length` positions. Amounts in base
 * units, positions in `lengthUnit`.
 */
export type Period = {
  limit: bigint;
  /** Paid inside the window that ends at the position the mandate was read at. */
  spent: bigint;
  length: number;
  lengthUnit: string;
  /** Payments inside that window. */
  payments: number;
  /** Payments the chain keeps per window, or null if it has no such limit. */
  maxPayments: number | null;
  /** When the oldest payment in the window leaves it and frees its amount, or null if none. */
  resetsAt: number | null;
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
 */
export type RefusalReason =
  | "ruleNotFound"
  | "ruleNotApplicable"
  | "expired"
  | "notSigner"
  | "noSigner"
  | "wrongContract"
  | "functionNotAllowed"
  | "badArgs"
  | "fromNotAccount"
  | "payeeNotAllowed"
  | "amountNotPositive"
  | "amountAboveCap"
  | "periodCapReached"
  | "periodHistoryFull"
  | "unknown";
