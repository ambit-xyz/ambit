import type { ChainProfile } from "@ambit-xyz/mandate";
import { StrKey } from "@stellar/stellar-sdk";

/** What a mandate's fields look like on Stellar. `validateMandate` takes it in its context. */
export const stellarProfile: ChainProfile = {
  namespace: "stellar",
  networks: ["testnet", "pubnet"],
  pilotNetworks: ["pubnet"],
  // Soroban contracts hold amounts as i128.
  maxBaseUnits: 2n ** 127n - 1n,
  // A smart account and a Stellar Asset Contract are both contracts: C-addresses.
  isAccount: (address) => StrKey.isValidContract(address),
  isAsset: (address) => StrKey.isValidContract(address),
  isSigner: (type, key) => type === "ed25519" && StrKey.isValidEd25519PublicKey(key),
  isPayee: (address) => StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address),
};
