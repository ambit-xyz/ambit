import type { ChainId } from "../types.js";
import { stellarProfile } from "./stellar.js";

/** CAIP-2 chain ID syntax, `namespace:reference`, for example `stellar:testnet`. */
export const CHAIN_ID_PATTERN = "^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$";

/**
 * What a mandate's fields look like on one chain. Pure: no network and no chain SDK. The mandate's
 * `network` picks the profile by its namespace.
 */
export type ChainProfile = {
  namespace: string;
  networks: readonly string[];
  /** References where the pilot cap applies. */
  pilotNetworks: readonly string[];
  decimals: number;
  /** Largest amount the chain's contracts can hold, in base units. */
  maxBaseUnits: bigint;
  /** A smart account or asset contract address. */
  isAccount(address: string): boolean;
  isSigner(type: string, key: string): boolean;
  isPayee(address: string): boolean;
};

const PROFILES: readonly ChainProfile[] = [stellarProfile];

export const splitChainId = (id: string): { namespace: string; reference: string } | null => {
  if (!new RegExp(CHAIN_ID_PATTERN).test(id)) return null;
  const [namespace = "", reference = ""] = id.split(":");
  return { namespace, reference };
};

/** The profile for a CAIP-2 ID, or null if its namespace or reference is not supported. */
export const profileFor = (id: ChainId): ChainProfile | null => {
  const parts = splitChainId(id);
  if (!parts) return null;
  const profile = PROFILES.find((p) => p.namespace === parts.namespace);
  return profile?.networks.includes(parts.reference) ? profile : null;
};
