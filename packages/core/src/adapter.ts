import type { MandateError } from "@ambit/mandate";
import type { ChainId } from "./chain.js";
import type { OwnerSigner } from "./signer.js";
import type { OnChainMandate, RefusalReason } from "./types.js";

/** Where a chain is now, read in one call so the two agree: a ledger, slot or block, and its time. */
export type ChainPosition = { position: number; time: Date };

/**
 * One error a refused call raised, with the contract or program that raised it. The code alone is
 * not enough on every chain: two programs can use the same numbers.
 */
export type ContractError = { source: string; code: number };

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
   * Turns a mandate into what this chain installs, as of `at`. Pass the same `at` to the preview
   * and to the install so they match. The chain package types the result.
   */
  compile(mandate: unknown, at: ChainPosition): CompileOutcome;
  /**
   * Installs a compiled mandate, signed and paid by `owner`. Never reports success unless the
   * whole mandate is on the chain: on failure it throws `MandateInstallError`.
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
  /** Maps the errors of a refused payment to a reason. */
  refusalReason(errors: ContractError[]): RefusalReason;
}
