import type { ChainError } from "./adapter.js";
import type { Refusal, RefusalReason } from "./types.js";

const SENTENCES: Record<Exclude<RefusalReason, "unknown">, string> = {
  ruleNotFound: "No mandate rule: it was revoked, or never installed on this account.",
  ruleNotApplicable:
    "The mandate rule does not cover this payment: it has ended, the payment is in another asset, or the key is not on the rule.",
  notSigner: "The key that signed is not a signer of the mandate rule.",
  noSigner: "The payment carries no signature from the mandate's agent.",
  badSignature:
    "The agent's signature does not verify: it was made with another key or over other data.",
  malformedAuth:
    "The payment's authorization is malformed: it names a different number of rules than it signs for. The client that built it has a bug.",
  wrongContract: "The mandate rule is for another asset contract.",
  functionNotAllowed: "The mandate only allows transfers of its asset.",
  badArgs: "The transfer's arguments are not valid.",
  fromNotAccount: "The transfer does not pay from the mandate's account.",
  payeeNotAllowed: "The payee is not an allowed payee of this mandate.",
  amountNotPositive: "The amount must be more than 0.",
  amountAboveCap: "The amount is over the mandate's cap per payment.",
  periodCapReached: "The payment would go over the mandate's cap per period.",
  periodHistoryFull: "This period already holds the most payments the chain keeps.",
  insufficientBalance: "The account does not hold enough of the asset for this payment.",
  payeeCannotReceive:
    "The payee cannot receive this asset: its account does not exist, or it has not opted in to the asset (on Stellar, a trustline).",
  assetFrozen: "The asset's issuer has frozen it for the account or the payee.",
};

const describe = (e: ChainError) =>
  `${e.host ? `${e.host} error` : "error"} ${e.code}${e.source ? ` from ${e.source}` : ""}`;

/** The refusal in one plain sentence. For `unknown` it lists the raw errors. */
export const explainRefusal = ({ reason, errors }: Refusal): string => {
  if (reason !== "unknown") return SENTENCES[reason];
  if (errors.length === 0) return "The chain refused the payment without an error code.";
  return `The chain refused the payment for a reason Ambit does not recognise: ${errors.map(describe).join(", ")}.`;
};
