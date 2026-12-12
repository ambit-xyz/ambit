import { type ChainId, splitChainId } from "@ambit-xyz/mandate";

export type { ChainId };

/** `stellar:testnet` → `{ namespace: "stellar", reference: "testnet" }`. Throws on bad syntax. */
export const parseChainId = (id: ChainId): { namespace: string; reference: string } => {
  const parts = splitChainId(id);
  if (!parts) throw new Error(`not a CAIP-2 chain ID: ${id}`);
  return parts;
};
