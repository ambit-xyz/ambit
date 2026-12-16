import type { ChainProfile } from "@ambit-xyz/mandate";
import { isAddress } from "@solana/kit";

/** CAIP-2 references: the first 32 characters of each cluster's genesis hash. */
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

export const SOLANA_MAINNET = `solana:${MAINNET}`;
export const SOLANA_DEVNET = `solana:${DEVNET}`;

export const solanaProfile: ChainProfile = {
  namespace: "solana",
  networks: [MAINNET, DEVNET],
  pilotNetworks: [MAINNET],
  // The program and SPL Token hold amounts as u64.
  maxBaseUnits: 2n ** 64n - 1n,
  // The account is a `SmartAccount` address and the asset a mint: both plain public keys.
  isAccount: isAddress,
  isAsset: isAddress,
  isSigner: (type, key) => type === "ed25519" && isAddress(key),
  // A payee is a wallet address. The payment goes to a token account that wallet owns.
  isPayee: isAddress,
};
