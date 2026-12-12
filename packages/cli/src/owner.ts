import { readFile, stat } from "node:fs/promises";
import type { ChainModule, OwnerSigner } from "@ambit-xyz/core";
import { CliError, type Deps } from "./io.js";

export type OwnerOptions = { owner?: string; ownerFile?: string };

// A name, never an option: it is passed to another program.
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/**
 * The owner signer, from a named identity or a key file. Never from an environment variable, which
 * leaks through shell history and process listings. The secret is used only to build the signer.
 */
export const ownerSigner = async (
  opts: OwnerOptions,
  network: string,
  module: ChainModule,
  deps: Deps,
): Promise<OwnerSigner> => {
  let secret: string;
  let source: string;
  if (opts.owner !== undefined) {
    if (!IDENTITY.test(opts.owner)) throw new CliError(`not an identity name: ${opts.owner}`);
    const lookup = deps.identities[module.namespace];
    if (!lookup) throw new CliError(`--owner is not supported on ${network}: pass --owner-file`);
    secret = await lookup(opts.owner);
    source = `identity ${opts.owner}`;
  } else if (opts.ownerFile !== undefined) {
    const { mode } = await stat(opts.ownerFile);
    if (process.platform !== "win32" && mode & 0o077) {
      deps.err(`warning: other users of this machine can read ${opts.ownerFile}`);
    }
    secret = (await readFile(opts.ownerFile, "utf8")).trim();
    source = opts.ownerFile;
  } else {
    throw new CliError("the owner signs this: pass --owner <name> or --owner-file <path>");
  }
  try {
    return module.signerFromSecret(secret);
  } catch {
    // The chain package's message may quote the secret.
    throw new CliError(`${source} does not hold a secret key for ${network}`);
  }
};
