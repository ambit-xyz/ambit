// Test helpers for the testnet suite. Not part of the package.
import { readFileSync } from "node:fs";
import { type ChainId, networkEntry, required } from "@ambit-xyz/core";
import { type StellarNetworkConfig, stellarConfig } from "../src/network.js";

export { required };

export const loadNetwork = (chain: ChainId): StellarNetworkConfig =>
  stellarConfig(
    networkEntry(
      JSON.parse(readFileSync(new URL("../../../config/networks.json", import.meta.url), "utf8")),
      chain,
    ),
  );

/** Funds a testnet G-address through friendbot. */
export const fundWithFriendbot = async (
  config: StellarNetworkConfig,
  network: ChainId,
  address: string,
) => {
  const url = required(config.friendbotUrl, "friendbotUrl", network);
  const res = await fetch(`${url}?addr=${encodeURIComponent(address)}`);
  if (!res.ok) throw new Error(`friendbot failed: ${res.status} ${await res.text()}`);
};
