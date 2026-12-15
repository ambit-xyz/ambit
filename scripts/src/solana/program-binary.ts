import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WORKSPACE = new URL("../../../contracts/solana/", import.meta.url);
const SOURCE = new URL("ambit-account/src/lib.rs", WORKSPACE);

/** Where `anchor build` writes the program, and the keypair whose address a first deploy takes. */
export const PROGRAM_BINARY = fileURLToPath(new URL("target/deploy/ambit_account.so", WORKSPACE));
export const PROGRAM_KEYPAIR = fileURLToPath(
  new URL("target/deploy/ambit_account-keypair.json", WORKSPACE),
);

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** Reads the built program. Run `anchor build` in contracts/solana first. */
export const readProgramBinary = (): Buffer => {
  if (!existsSync(PROGRAM_BINARY)) {
    throw new Error(`${PROGRAM_BINARY} is missing: run \`anchor build\` in contracts/solana`);
  }
  return readFileSync(PROGRAM_BINARY);
};

/** The address compiled into the program by `declare_id!`. It only runs at that address. */
export const declaredProgramId = (): string => {
  const match = /declare_id!\("([1-9A-HJ-NP-Za-km-z]+)"\)/.exec(readFileSync(SOURCE, "utf8"));
  if (!match?.[1]) throw new Error("declare_id! not found in ambit-account/src/lib.rs");
  return match[1];
};

/**
 * Whether a program dumped from the chain is `binary`. The chain may hold more bytes than the
 * binary, since a program's data account never shrinks: the rest must be zeros.
 */
export const matchesBinary = (dumped: Uint8Array, binary: Uint8Array): boolean =>
  dumped.length >= binary.length &&
  Buffer.compare(dumped.subarray(0, binary.length), binary) === 0 &&
  dumped.subarray(binary.length).every((byte) => byte === 0);
