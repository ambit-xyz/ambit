import type { ChainProfile } from "./profile.js";
import { isAccountAddress, isContractAddress } from "./stellar-strkey.js";

export const stellarProfile: ChainProfile = {
  namespace: "stellar",
  networks: ["testnet", "pubnet"],
  pilotNetworks: ["pubnet"],
  // Stroops: 1 USDC = 10^7.
  decimals: 7,
  // Soroban contracts hold amounts as i128.
  maxBaseUnits: 2n ** 127n - 1n,
  // Smart accounts and the USDC Stellar Asset Contract are both C-addresses.
  isAccount: isContractAddress,
  isSigner: (type, key) => type === "ed25519" && isAccountAddress(key),
  isPayee: (address) => isAccountAddress(address) || isContractAddress(address),
};
