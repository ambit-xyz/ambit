import type { ChainId } from "./chain.js";
import type { OnChainMandate, RefusalReason } from "./types.js";

/** Where a chain is now, read in one call so the two agree: a ledger, slot or block, and its time. */
export type ChainPosition = { position: number; time: Date };

/**
 * One error a refused call raised, with the contract or program that raised it. The code alone is
 * not enough on every chain: two programs can use the same numbers.
 */
export type ContractError = { source: string; code: number };

/** What a chain package implements so the CLI, SDK and dashboard work on that chain. */
export interface ChainAdapter {
  readonly chain: ChainId;
  currentPosition(): Promise<ChainPosition>;
  /**
   * Turns a mandate into what this chain installs, as of `at`. Pass the same `at` to the preview
   * and to the install so they match. The chain package types the result.
   */
  compile(mandate: unknown, at: ChainPosition): unknown;
  readMandate(account: string, ruleRef: string): Promise<OnChainMandate | null>;
  listMandates(account: string): Promise<OnChainMandate[]>;
  /** Maps the errors of a refused payment to a reason. */
  refusalReason(errors: ContractError[]): RefusalReason;
}
