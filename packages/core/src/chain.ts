import { CHAIN_ID_PATTERN, type ChainId } from "@ambit/mandate";

export type { ChainId };

const CHAIN_ID = new RegExp(CHAIN_ID_PATTERN);

/** `stellar:testnet` → `{ namespace: "stellar", reference: "testnet" }`. Throws on bad syntax. */
export const parseChainId = (id: ChainId): { namespace: string; reference: string } => {
  if (!CHAIN_ID.test(id)) throw new Error(`not a CAIP-2 chain ID: ${id}`);
  const [namespace = "", reference = ""] = id.split(":");
  return { namespace, reference };
};
