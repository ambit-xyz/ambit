/** Mandate format version. */
export const MANDATE_VERSION = "ambit-mandate/0";

export { toBaseUnits } from "./amount.js";
export { canonicalize } from "./canonical.js";
export { CHAIN_ID_PATTERN, type ChainProfile, profileFor } from "./chains/profile.js";
export { stellarProfile } from "./chains/stellar.js";
export {
  type AmbitPolicyParams,
  type CompileContext,
  type CompiledMandate,
  type CompiledRule,
  type CompileResult,
  compile,
  type ExternalSigner,
  LEDGER_SECONDS,
  MAX_RULE_NAME_BYTES,
  MAX_RULE_POLICIES,
  MAX_RULE_SIGNERS,
  PERIOD_LEDGERS,
  RULE_NAME_PREFIX,
  type SpendingLimitParams,
} from "./compile.js";
export { type ErrorCode, type MandateError, MESSAGES } from "./errors.js";
export { mandateHash, mandateHashBytes } from "./hash.js";
export { mandateSchema } from "./schema.js";
export type { ChainId, Mandate, Period } from "./types.js";
export {
  MAX_PAYEES,
  MAX_VALID_DAYS,
  PILOT_CAP,
  type ValidationContext,
  type ValidationResult,
  validateMandate,
} from "./validate.js";
