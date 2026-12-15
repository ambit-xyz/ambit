// Deploys or upgrades `ambit-account` on a Solana cluster with the Solana CLI.
//
//   (cd contracts/solana && anchor build)
//   pnpm deploy:program [--network solana:<reference>] [--keypair <file>] [--upgrade] [--write]
//
// A first deployment takes the address of `--program-keypair`. A program that is already there
// is only replaced with `--upgrade`, and only by its upgrade authority. `--dry-run` runs every
// check and sends nothing. `--write` records the address and the binary hash in
// `config/networks.json`.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writeNetworkFields } from "../shared/networks.js";
import { address, deployProgram, dumpProgram, keypairAddress, showProgram } from "./cli.js";
import { assertCluster, DEVNET, loadSolanaNetwork } from "./cluster.js";
import {
  declaredProgramId,
  matchesBinary,
  PROGRAM_BINARY,
  PROGRAM_KEYPAIR,
  readProgramBinary,
  sha256,
} from "./program-binary.js";

const { values } = parseArgs({
  options: {
    network: { type: "string", default: DEVNET },
    "rpc-url": { type: "string" },
    keypair: { type: "string" },
    "program-keypair": { type: "string", default: PROGRAM_KEYPAIR },
    upgrade: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    write: { type: "boolean", default: false },
  },
});

try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url));
} catch {
  // No .env file: the environment and config/networks.json are enough.
}

const network = loadSolanaNetwork(values.network ?? DEVNET, values["rpc-url"]);
await assertCluster(network);

const binary = readProgramBinary();
const binaryHash = sha256(binary);
const programId = declaredProgramId();
if (network.programId && network.programId !== programId) {
  throw new Error(`networks.json records ${network.programId}, the source declares ${programId}`);
}

const authority = address(values.keypair);
const deployed = showProgram(network.rpcUrl, programId);
if (deployed && !values.upgrade) {
  throw new Error(`${programId} is already deployed. Pass --upgrade to replace its code.`);
}
if (!deployed && values.upgrade) {
  throw new Error(`${programId} is not deployed on ${network.chain}: nothing to upgrade`);
}
if (deployed && deployed.authority !== authority) {
  throw new Error(`the upgrade authority is ${deployed.authority}, the keypair is ${authority}`);
}

const programKeypair = values["program-keypair"] ?? PROGRAM_KEYPAIR;
if (!deployed && keypairAddress(programKeypair) !== programId) {
  throw new Error(`${programKeypair} is not the keypair of ${programId}`);
}

const plan = {
  network: network.chain,
  programId,
  action: deployed ? "upgrade" : "deploy",
  authority,
  binaryHash,
  previousBinaryHash: network.binaryHash,
};
if (values["dry-run"]) {
  console.log(JSON.stringify({ ...plan, sent: false }, null, 2));
  process.exit(0);
}

const signature = deployProgram({
  rpcUrl: network.rpcUrl,
  binary: PROGRAM_BINARY,
  program: deployed ? programId : programKeypair,
  keypair: values.keypair,
});

const scratch = mkdtempSync(join(tmpdir(), "ambit-account-"));
try {
  const dump = join(scratch, "program.so");
  dumpProgram(network.rpcUrl, programId, dump);
  if (!matchesBinary(readFileSync(dump), binary)) {
    throw new Error(`the program on ${network.chain} is not the binary that was deployed`);
  }
} finally {
  rmSync(scratch, { recursive: true });
}

if (values.write) {
  writeNetworkFields(network.chain, {
    ambitAccount: programId,
    ambitAccountBinaryHash: binaryHash,
  });
}

console.log(JSON.stringify({ ...plan, signature, sent: true, written: values.write }, null, 2));
