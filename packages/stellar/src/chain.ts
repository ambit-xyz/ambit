import type { ChainModule, OwnerSigner } from "@ambit-xyz/core";
import { Keypair } from "@stellar/stellar-sdk";
import { stellar } from "./adapter.js";
import { stellarConfig } from "./network.js";
import { stellarProfile } from "./profile.js";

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
  profile: stellarProfile,
  createAdapter: ({ network, entry, rpcUrl }) =>
    stellar({ network, config: stellarConfig(entry), ...(rpcUrl ? { rpcUrl } : {}) }),
  signerFromSecret: keypairSigner,
  // The stellar CLI keeps named identities: `stellar keys show <name>` prints the secret.
  keyStore: { command: "stellar", args: (name) => ["keys", "show", name] },
  // From the platform's secure random source (Web Crypto), through the SDK.
  generateAgentKey: () => {
    const keypair = Keypair.random();
    return {
      signer: { type: "ed25519", publicKey: keypair.publicKey() },
      secret: keypair.secret(),
    };
  },
};
