// Builds `ambit-account` for a Solana cluster, then deploys or upgrades it with the Solana CLI.
//
//   pnpm deploy:program [--network solana:<reference>] [--upgrade] [--dry-run] [--write]
//
// Both keys come from `$AMBIT_SECRET_DIR/solana/<cluster>/`: `deployer.json` pays and is the
// upgrade authority, `ambit_account-keypair.json` gives the program its address. A program that
// is already there is only replaced with `--upgrade`. `--dry-run` runs every check and sends
// nothing. `--write` records the address and the binary hash in `config/networks.json`.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writeNetworkFields } from "../shared/networks.js";
import { deployProgram, dumpProgram, keypairAddress, showProgram } from "./cli.js";
import { assertCluster, DEVNET, loadSolanaNetwork } from "./cluster.js";
import {
  buildProgram,
  declaredAmbitSigner,
  declaredProgramId,
  matchesBinary,
  networkFeature,
  PROGRAM_BINARY,
  readProgramBinary,
  sha256,
} from "./program-binary.js";
import { clusterKeys } from "./secrets.js";

const { values } = parseArgs({
  options: {
    network: { type: "string", default: DEVNET },
    "rpc-url": { type: "string" },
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
const keys = clusterKeys(network.cluster);

const feature = networkFeature(network.cluster);
const ambitSigner = declaredAmbitSigner(feature);
if (network.ambitSigner !== ambitSigner) {
  throw new Error(
    `networks.json records the Ambit signer ${network.ambitSigner}, the source declares ${ambitSigner}`,
  );
}
buildProgram(feature);

const binary = readProgramBinary();
const binaryHash = sha256(binary);
const programId = declaredProgramId();
if (network.programId && network.programId !== programId) {
  throw new Error(`networks.json records ${network.programId}, the source declares ${programId}`);
}

if (keypairAddress(keys.program) !== programId) {
  throw new Error(`${keys.program} is not the keypair of ${programId}`);
}

const authority = keypairAddress(keys.deployer);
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

const plan = {
  network: network.chain,
  programId,
  ambitSigner,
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
  program: deployed ? programId : keys.program,
  deployer: keys.deployer,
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
