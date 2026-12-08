/**
 * Signs for the owner, who manages mandates. The key stays with the caller: a key file, a wallet, a
 * passkey or a remote signer. Signing is asynchronous because most of these are.
 */
export interface OwnerSigner {
  /** The owner's address, in the chain's own format. */
  readonly address: string;
  /** Signs bytes the chain package builds: a transaction or an authorization digest. */
  sign(message: Uint8Array): Promise<Uint8Array>;
}
