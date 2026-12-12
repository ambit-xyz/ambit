import type { OwnerSigner } from "@ambit-xyz/core";
import type { Keypair } from "@stellar/stellar-sdk";

/** A key that signs: a Keypair held here, or an `OwnerSigner` whose key stays with the caller. */
export type Signing = Keypair | OwnerSigner;

/** Either kind of key as an `OwnerSigner`. */
export const signerOf = (key: Signing): OwnerSigner =>
  "address" in key
    ? key
    : { address: key.publicKey(), sign: async (message) => key.sign(Buffer.from(message)) };
