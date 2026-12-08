/** Mandate format version. */
export const MANDATE_VERSION = "ambit-mandate/0";

export { fromBaseUnits, toBaseUnits } from "./amount.js";
export { canonicalize } from "./canonical.js";
export { CHAIN_ID_PATTERN, type ChainProfile, profileFor } from "./chains/profile.js";
export { stellarProfile } from "./chains/stellar.js";
export { type ErrorCode, type MandateError, MESSAGES } from "./errors.js";
export { mandateHash, mandateHashBytes } from "./hash.js";
export { mandateSchema } from "./schema.js";
export type { AssetInfo, ChainId, Mandate, Period } from "./types.js";
export {
  MAX_PAYEES,
  MAX_VALID_DAYS,
  type ValidationContext,
  type ValidationResult,
  validateMandate,
} from "./validate.js";
