import { readFileSync } from "node:fs";

/**
 * The secret key of the funded devnet wallet that owns the test account and pays for the run.
 * `SOLANA_DEVNET_KEY` holds the key itself, as the JSON byte array of a Solana CLI keypair file,
 * for CI. `SOLANA_DEVNET_WALLET` names such a file, for a local run. It must never be a deploy key.
 */
export const testWalletKey = (): Uint8Array => {
  const { SOLANA_DEVNET_KEY: key, SOLANA_DEVNET_WALLET: file } = process.env;
  const json = key || (file ? readFileSync(file, "utf8") : undefined);
  if (!json) {
    throw new Error(
      "set SOLANA_DEVNET_WALLET to a funded devnet keypair file, or SOLANA_DEVNET_KEY to its content",
    );
  }
  return Uint8Array.from(JSON.parse(json) as number[]);
};
