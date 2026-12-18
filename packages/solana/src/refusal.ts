/**
 * Why a transaction was refused. The names a payment can meet are the ones the other chain
 * packages use for the same refusal. The rest name a mistake in an owner call.
 */
export type RefusalReason =
  | "ruleNotFound"
  | "expired"
  | "noSigner"
  | "ruleNotApplicable"
  | "payeeNotAllowed"
  | "amountNotPositive"
  | "amountAboveCap"
  | "periodCapReached"
  | "periodHistoryFull"
  | "insufficientBalance"
  | "payeeCannotReceive"
  | "feeNotCovered"
  | "lastDefaultRule"
  | "invalidSigners"
  | "invalidPolicies"
  | "invalidPayees"
  | "invalidLimits"
  | "invalidValidUntil"
  | "ruleLimitReached"
  | "passkeyNotVerified"
  | "invalidPasskeyAssertion"
  | "passkeyChallengeMismatch"
  | "ambitSignerMissing"
  | "unknown";

export type Refusal = {
  reason: RefusalReason;
  message: string;
  code: number | null;
  detail: string;
};

const MESSAGES: Record<Exclude<RefusalReason, "unknown">, string> = {
  ruleNotFound: "No mandate rule: it was revoked, or never installed on this account.",
  expired: "The mandate has ended.",
  noSigner: "The key that signed is not a signer of the rule.",
  ruleNotApplicable:
    "The rule does not cover this action: a mandate rule pays only its own asset and cannot manage rules.",
  payeeNotAllowed: "The payee is not an allowed payee of this mandate.",
  amountNotPositive: "The amount must be more than 0.",
  amountAboveCap: "The amount is over the mandate's cap per payment.",
  periodCapReached: "The payment would go over the mandate's cap per period.",
  periodHistoryFull: "This period already holds the most payments the chain keeps.",
  insufficientBalance: "The account does not hold enough of the asset for this payment.",
  payeeCannotReceive: "The payee has no token account for this asset.",
  feeNotCovered: "The key that pays the transaction fee does not hold enough SOL.",
  lastDefaultRule: "The last owner rule of an account cannot be removed.",
  invalidSigners: "A rule needs 1 to 4 distinct signers.",
  invalidPolicies: "An owner rule takes no policy, a mandate rule takes 1 or 2 of different kinds.",
  invalidPayees: "A mandate needs 1 to 20 distinct payees.",
  invalidLimits:
    "Caps and the period must be positive, and the cap per payment at most the cap per period.",
  invalidValidUntil: "An owner rule has no end date, a mandate rule needs one in the future.",
  ruleLimitReached: "The account cannot hold more rules.",
  passkeyNotVerified: "No passkey signature check precedes the instruction.",
  invalidPasskeyAssertion:
    "The passkey assertion is malformed or was made without user verification.",
  passkeyChallengeMismatch: "The passkey signed something other than this action.",
  ambitSignerMissing: "A payment under a mandate needs Ambit's signature next to the agent's.",
};

/** `AmbitError` in the program, in declaration order. The program only ever appends. */
const PROGRAM_ERRORS: readonly Exclude<RefusalReason, "unknown">[] = [
  "ruleNotFound",
  "expired",
  "noSigner",
  "ruleNotApplicable",
  "payeeNotAllowed",
  "amountNotPositive",
  "amountAboveCap",
  "periodCapReached",
  "periodHistoryFull",
  "lastDefaultRule",
  "invalidSigners",
  "invalidPolicies",
  "invalidPayees",
  "invalidLimits",
  "invalidValidUntil",
  "ruleLimitReached",
  "passkeyNotVerified",
  "invalidPasskeyAssertion",
  "passkeyChallengeMismatch",
  "ambitSignerMissing",
];

export const PROGRAM_ERROR_BASE = 6000;

/** SPL Token `InsufficientFunds`, raised inside the program's transfer. */
const TOKEN_INSUFFICIENT_FUNDS = 1;
/** Anchor `AccountNotInitialized`. */
const ANCHOR_ACCOUNT_NOT_INITIALIZED = 3012;

const FEE_ERRORS = ["AccountNotFound", "InsufficientFundsForFee", "InsufficientFundsForRent"];

// The RPC client gives large integers as `bigint`, which JSON cannot hold.
const toJson = (error: unknown): string =>
  JSON.stringify(error, (_, value) => (typeof value === "bigint" ? Number(value) : value));

const customCode = (error: unknown): number | null => {
  const instruction = (error as { InstructionError?: unknown } | null)?.InstructionError;
  if (!Array.isArray(instruction)) return null;
  const code = (instruction[1] as { Custom?: unknown } | null)?.Custom;
  return typeof code === "number" || typeof code === "bigint" ? Number(code) : null;
};

const reasonOf = (error: unknown, code: number | null, logs: readonly string[]): RefusalReason => {
  if (typeof error === "string" && FEE_ERRORS.includes(error)) return "feeNotCovered";
  if (code === null) return "unknown";
  if (code === TOKEN_INSUFFICIENT_FUNDS) return "insufficientBalance";
  if (code === ANCHOR_ACCOUNT_NOT_INITIALIZED) {
    return logs.some((line) => line.includes("account: destination."))
      ? "payeeCannotReceive"
      : "unknown";
  }
  return PROGRAM_ERRORS[code - PROGRAM_ERROR_BASE] ?? "unknown";
};

/**
 * Names the refusal behind a transaction error, as `simulateTransaction` or a landed transaction
 * reports it. `logs` tell a missing payee token account from other missing accounts, and are only
 * there for a simulation.
 */
export const refusalOf = (error: unknown, logs: readonly string[] = []): Refusal => {
  const code = customCode(error);
  const reason = reasonOf(error, code, logs);
  const detail = toJson(error);
  const message =
    reason === "unknown"
      ? `The chain refused the transaction for a reason Ambit does not recognise: ${detail}.`
      : MESSAGES[reason];
  return { reason, message, code, detail };
};
