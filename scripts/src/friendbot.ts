import { type ChainId, required } from "@ambit-xyz/core";
import type { StellarNetworkConfig } from "@ambit-xyz/stellar";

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
