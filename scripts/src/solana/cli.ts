import { execFileSync } from "node:child_process";

const run = (program: string, args: string[]): string =>
  execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const solana = (rpcUrl: string, args: string[]): string =>
  run("solana", [...args, "--url", rpcUrl]);

export interface DeployedProgram {
  programId: string;
  authority: string;
  lastDeploySlot: number;
}

export const keypairAddress = (path: string): string => run("solana-keygen", ["pubkey", path]);

/** The program as deployed, or `null` when the cluster has nothing at that address. */
export const showProgram = (rpcUrl: string, programId: string): DeployedProgram | null => {
  try {
    return JSON.parse(solana(rpcUrl, ["program", "show", programId, "--output", "json"]));
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "");
    if (stderr.includes("Unable to find the account")) return null;
    throw new Error(stderr.trim() || String(error));
  }
};

export interface DeployOptions {
  rpcUrl: string;
  binary: string;
  /** A keypair file for a first deployment, the program's address for an upgrade. */
  program: string;
  /** Pays the fees and becomes, or already is, the upgrade authority. */
  deployer: string;
}

/** Deploys or upgrades with the payer as upgrade authority. Returns the transaction signature. */
export const deployProgram = ({ rpcUrl, binary, program, deployer }: DeployOptions): string => {
  const output = solana(rpcUrl, [
    "program",
    "deploy",
    binary,
    "--program-id",
    program,
    "--keypair",
    deployer,
    "--output",
    "json",
  ]);
  return (JSON.parse(output) as { signature: string }).signature;
};

export const dumpProgram = (rpcUrl: string, programId: string, file: string): void => {
  solana(rpcUrl, ["program", "dump", programId, file]);
};
