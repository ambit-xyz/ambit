import type { ChainModule, OwnerSigner } from "@ambit/core";
import { Keypair } from "@stellar/stellar-sdk";
import { stellar } from "./adapter.js";
import { stellarConfig } from "./network.js";

/** An owner signer from a Stellar secret key (`S…`). The key stays in this process. */
export const keypairSigner = (secret: string): OwnerSigner => {
  const keypair = Keypair.fromSecret(secret);
  return {
    address: keypair.publicKey(),
    sign: async (message) => new Uint8Array(keypair.sign(message as Buffer)),
  };
};

/** The Stellar chain package, for apps that pick a chain by the network's namespace. */
export const stellarChain: ChainModule = {
  namespace: "stellar",
  createAdapter: ({ network, entry, rpcUrl }) =>
    stellar({ network, config: stellarConfig(entry), ...(rpcUrl ? { rpcUrl } : {}) }),
  signerFromSecret: keypairSigner,
};
