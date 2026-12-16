import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  type KeyPairSigner,
} from "@solana/kit";

export type TestKey = { signer: KeyPairSigner; address: Address; secretKey: Uint8Array };

/** A new key with its 64-byte secret, in the layout of a Solana CLI keypair file. */
export const newKey = async (): Promise<TestKey> => {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
  const secretKey = new Uint8Array([...seed, ...getAddressEncoder().encode(signer.address)]);
  return { signer, address: signer.address, secretKey };
};
