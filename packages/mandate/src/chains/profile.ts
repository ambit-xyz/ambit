import type { ChainId } from "../types.js";

/** CAIP-2 chain ID syntax, `namespace:reference`, for example `stellar:testnet`. */
export const CHAIN_ID_PATTERN = "^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$";

/**
 * What a mandate's fields look like on one chain. Each chain package provides its own; the caller
 * of `validateMandate` passes the one for the mandate's network, so this package knows no chain.
 */
export type ChainProfile = {
  namespace: string;
  networks: readonly string[];
  /** References where the pilot cap applies. */
  pilotNetworks: readonly string[];
  /** Largest amount the chain's contracts can hold, in base units. */
  maxBaseUnits: bigint;
  /** The account a mandate is installed on. */
  isAccount(address: string): boolean;
  /** The asset's on-chain identifier, the contract a mandate rule is scoped to. */
  isAsset(address: string): boolean;
  isSigner(type: string, key: string): boolean;
  isPayee(address: string): boolean;
};

const CHAIN_ID = new RegExp(CHAIN_ID_PATTERN);

/** `stellar:testnet` → `{ namespace: "stellar", reference: "testnet" }`, or null on bad syntax. */
export const splitChainId = (id: string): { namespace: string; reference: string } | null => {
  if (!CHAIN_ID.test(id)) return null;
  const [namespace = "", reference = ""] = id.split(":");
  return { namespace, reference };
};

/** Whether `profile` serves the network `id`: its namespace, and one of its references. */
export const profileCovers = (profile: ChainProfile, id: ChainId): boolean => {
  const parts = splitChainId(id);
  return (
    parts !== null &&
    parts.namespace === profile.namespace &&
    profile.networks.includes(parts.reference)
  );
};
