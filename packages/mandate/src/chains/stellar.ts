import type { ChainProfile } from "./profile.js";
import { isAccountAddress, isContractAddress } from "./stellar-strkey.js";

export const stellarProfile: ChainProfile = {
  namespace: "stellar",
  networks: ["testnet", "pubnet"],
  pilotNetworks: ["pubnet"],
  // Soroban contracts hold amounts as i128.
  maxBaseUnits: 2n ** 127n - 1n,
  isAccount: isContractAddress,
  isSigner: (type, key) => type === "ed25519" && isAccountAddress(key),
  isPayee: (address) => isAccountAddress(address) || isContractAddress(address),
};
