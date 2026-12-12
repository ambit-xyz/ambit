import type { MandateError } from "@ambit-xyz/mandate";
import type { ChainId } from "./chain.js";
import type { OwnerSigner } from "./signer.js";
import type { OnChainMandate, Refusal } from "./types.js";

/** Where a chain is now, read in one call so the two agree: a ledger, slot or block, and its time. */
export type ChainPosition = { position: number; time: Date };

/**
 * One error a refused call raised, with the contract or program that raised it (`source`, empty
 * when the chain does not say). The code alone is not enough on every chain: two programs can use
 * the same numbers. `code` is the contract's own error code, unless `host` is set: then the chain
 * itself raised the error, for example a signature that does not verify, `host` names its kind and
 * `code` is the chain's code for it.
 */
export type ChainError = { source: string; code: number; host?: string };

/** A compiled mandate, ready to install, or why the mandate cannot be. The chain types `compiled`. */
export type CompileOutcome =
  | { ok: true; compiled: unknown }
  | { ok: false; errors: MandateError[] };

/** What an install left on the chain. */
export type InstallResult = { ruleRef: string; txHashes: string[] };

/** What a chain package implements so the CLI, SDK and dashboard work on that chain. */
export interface ChainAdapter {
  readonly chain: ChainId;
  currentPosition(): Promise<ChainPosition>;
  /**
   * Creates an account whose only signer for managing mandates is `owner`, who also pays the fee.
   * It starts with no mandate and no funds.
   */
  createAccount(owner: OwnerSigner): Promise<{ account: string; txHashes: string[] }>;
  /**
   * Turns a mandate into what this chain installs, as of `at`. Pass the same `at` to the preview
   * and to the install so they match. The chain package types the result.
   */
  compile(mandate: unknown, at: ChainPosition): CompileOutcome;
  /**
   * Installs a compiled mandate, signed and paid by `owner`. Each call is sent once and never
   * retried. Never reports success unless the whole mandate is on the chain: on failure it removes
   * what it added and throws `MandateInstallError`, which says whether anything is left.
   */
  installMandate(compiled: unknown, owner: OwnerSigner): Promise<InstallResult>;
  /** Removes a mandate rule. Refuses a rule that is not a mandate. */
  revokeMandate(
    account: string,
    ruleRef: string,
    owner: OwnerSigner,
  ): Promise<{ txHashes: string[] }>;
  /**
   * The rule that holds the mandate with this hash, or null. Reads only what identifies a mandate,
   * not its amounts, so it works on a rule whose asset the network config does not list: such a
   * rule can then still be revoked by its file.
   */
  findMandate(account: string, mandateHash: string): Promise<string | null>;
  /** Throws `UnsupportedAsset` for a mandate on an asset the network config does not list. */
  readMandate(account: string, ruleRef: string): Promise<OnChainMandate | null>;
  /** Throws `UnsupportedAsset` if any mandate on the account is on an unlisted asset. */
  listMandates(account: string): Promise<OnChainMandate[]>;
  /**
   * Why the chain refused a payment from `account`, from the errors it raised. A code is read by
   * the contract that raised it: the account, a mandate policy or a listed asset. Anything else is
   * `unknown`, with every error kept so the cause can still be looked up.
   */
  refusalReason(account: string, errors: ChainError[]): Refusal;
}
