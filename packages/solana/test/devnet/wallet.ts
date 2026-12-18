import { readFileSync } from "node:fs";

const secretKey = (key: string | undefined, file: string | undefined, missing: string) => {
  const json = key || (file ? readFileSync(file, "utf8") : undefined);
  if (!json) throw new Error(missing);
  return Uint8Array.from(JSON.parse(json) as number[]);
};

/**
 * The secret key of the funded devnet wallet that owns the test account and pays for the run.
 * `SOLANA_DEVNET_KEY` holds the key itself, as the JSON byte array of a Solana CLI keypair file,
 * for CI. `SOLANA_DEVNET_WALLET` names such a file, for a local run. It must never be a deploy key.
 */
export const testWalletKey = (): Uint8Array => {
  const { SOLANA_DEVNET_KEY: key, SOLANA_DEVNET_WALLET: file } = process.env;
  return secretKey(
    key,
    file,
    "set SOLANA_DEVNET_WALLET to a funded devnet keypair file, or SOLANA_DEVNET_KEY to its content",
  );
};

/**
 * The secret key of the Ambit signer the program on devnet is built with: every payment under a
 * mandate needs its signature. `SOLANA_DEVNET_AMBIT_SIGNER_KEY` holds the key itself, for CI.
 * `SOLANA_DEVNET_AMBIT_SIGNER` names its keypair file, for a local run.
 */
export const ambitSignerKey = (): Uint8Array => {
  const { SOLANA_DEVNET_AMBIT_SIGNER_KEY: key, SOLANA_DEVNET_AMBIT_SIGNER: file } = process.env;
  return secretKey(
    key,
    file,
    "set SOLANA_DEVNET_AMBIT_SIGNER to the devnet Ambit signer's keypair file, or SOLANA_DEVNET_AMBIT_SIGNER_KEY to its content",
  );
};
