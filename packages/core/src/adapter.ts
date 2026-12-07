import type { ChainId } from "./chain.js";
import type { OnChainMandate, RefusalReason } from "./types.js";

/** What a chain package implements so the CLI, SDK and dashboard work on that chain. */
export interface ChainAdapter {
  readonly chain: ChainId;
  /** Turns a mandate into what this chain installs. The chain package types the result. */
  compile(mandate: unknown, ctx: { currentPosition: number; now: Date }): unknown;
  readMandate(account: string, ruleRef: string): Promise<OnChainMandate | null>;
  listMandates(account: string): Promise<OnChainMandate[]>;
  /** Maps the contract error codes of a refused payment to a reason. */
  refusalReason(codes: number[]): RefusalReason;
}
