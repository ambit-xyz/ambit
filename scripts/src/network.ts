import { readFileSync } from "node:fs";
import { type ChainId, networkEntry, parseChainId, required } from "@ambit-xyz/core";
import { type StellarNetworkConfig, stellarConfig } from "@ambit-xyz/stellar";

export { type ChainId, required, type StellarNetworkConfig };

/** The default network of every script. */
export const TESTNET: ChainId = "stellar:testnet";

export const CONFIG_URL = new URL("../../config/networks.json", import.meta.url);

/** One network's entry of config/networks.json, checked. Throws for an ID the file does not list. */
export const loadNetwork = (chain: ChainId): StellarNetworkConfig => {
  parseChainId(chain);
  return stellarConfig(networkEntry(JSON.parse(readFileSync(CONFIG_URL, "utf8")), chain));
};
