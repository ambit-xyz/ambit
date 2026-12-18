import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WORKSPACE = new URL("../../../contracts/solana/", import.meta.url);
const SOURCE = new URL("ambit-account/src/lib.rs", WORKSPACE);
const CONSTANTS = new URL("ambit-account/src/common/constant.rs", WORKSPACE);

/** The program's cargo features that select a network, by the network's `cluster` name. */
const NETWORK_FEATURES: Record<string, string> = { devnet: "devnet" };

export const networkFeature = (cluster: string): string => {
  const feature = NETWORK_FEATURES[cluster];
  if (!feature) throw new Error(`ambit-account has no build for the cluster ${cluster}`);
  return feature;
};

/** The `AMBIT_SIGNER` a build with `feature` is compiled with. */
export const declaredAmbitSigner = (feature: string): string => {
  const declaration = new RegExp(
    `#\\[cfg\\(feature = "${feature}"\\)\\]\\s*pub const AMBIT_SIGNER: Pubkey = pubkey!\\("(\\w+)"\\);`,
  );
  const match = declaration.exec(readFileSync(CONSTANTS, "utf8"));
  if (!match?.[1]) throw new Error(`AMBIT_SIGNER for ${feature} not found in the program source`);
  return match[1];
};

/** Clusters refuse to deploy older SBF versions, and `cargo build-sbf` still defaults to v0. */
const SBF_ARCH = "v3";

/**
 * Builds the program for one network. A build without a network feature carries a test key as
 * `AMBIT_SIGNER`, so the binary to deploy is always built here.
 */
export const buildProgram = (feature: string): void => {
  execFileSync("cargo", ["build-sbf", "--features", feature, "--arch", SBF_ARCH], {
    cwd: fileURLToPath(WORKSPACE),
    stdio: ["ignore", "inherit", "inherit"],
  });
};

/** Where the build writes the program. */
export const PROGRAM_BINARY = fileURLToPath(new URL("target/deploy/ambit_account.so", WORKSPACE));

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export const readProgramBinary = (): Buffer => {
  if (!existsSync(PROGRAM_BINARY)) throw new Error(`${PROGRAM_BINARY} is missing`);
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
