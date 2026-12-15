import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SECRET_DIR_VARIABLE = "AMBIT_SECRET_DIR";

export interface ClusterKeys {
  /** Pays the fees and is the program's upgrade authority. */
  deployer: string;
  /** The keypair whose address is the program's. */
  program: string;
}

/** A key file that others on the machine can read is refused, as `ssh` does. */
const privateFile = (path: string): string => {
  if (!existsSync(path)) throw new Error(`${path} is missing`);
  if ((statSync(path).mode & 0o077) !== 0) {
    throw new Error(`${path} is readable by other users: run \`chmod 600\` on it`);
  }
  return path;
};

/**
 * The key files of one cluster, at `$AMBIT_SECRET_DIR/solana/<cluster>/`. There is no fallback to
 * the Solana CLI's own keypair, so a deployment cannot be signed by a key picked by accident.
 */
export const clusterKeys = (cluster: string): ClusterKeys => {
  const configured = process.env[SECRET_DIR_VARIABLE];
  if (!configured) throw new Error(`${SECRET_DIR_VARIABLE} is not set, see .env.example`);
  const root = configured.startsWith("~/") ? join(homedir(), configured.slice(2)) : configured;
  const directory = join(root, "solana", cluster);
  return {
    deployer: privateFile(join(directory, "deployer.json")),
    program: privateFile(join(directory, "ambit_account-keypair.json")),
  };
};
