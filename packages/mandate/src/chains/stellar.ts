import type { ChainProfile } from "./profile.js";
import { isAccountAddress, isContractAddress } from "./stellar-strkey.js";

export const stellarProfile: ChainProfile = {
  namespace: "stellar",
  networks: ["testnet", "pubnet"],
  pilotNetworks: ["pubnet"],
  // Soroban contracts hold amounts as i128.
  maxBaseUnits: 2n ** 127n - 1n,
  // A smart account and a Stellar Asset Contract are both contracts: C-addresses.
  isAccount: isContractAddress,
  isAsset: isContractAddress,
  isSigner: (type, key) => type === "ed25519" && isAccountAddress(key),
  isPayee: (address) => isAccountAddress(address) || isContractAddress(address),
};
