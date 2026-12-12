// Deploys a smart account (stock OpenZeppelin build) with one ed25519 owner signer.
//
//   pnpm deploy:account --network stellar:testnet --owner G... [--source <stellar keys name>]
//
// `--owner` is the public key of the owner signer. Only the Default rule is created.
// `--source` names a `stellar keys` identity that pays the fee. On testnet, without `--source`,
// a throwaway key is created and funded by friendbot. No secret is written to disk.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  createRpc,
  deployAccount,
  getContextRule,
  getContractWasmHash,
} from "@ambit-xyz/stellar/low-level";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { fundWithFriendbot } from "./friendbot.js";
import { loadNetwork, TESTNET } from "./network.js";

const { values } = parseArgs({
  options: {
    network: { type: "string", default: TESTNET },
    owner: { type: "string" },
    source: { type: "string" },
  },
});

const network = values.network ?? TESTNET;
const owner = values.owner;
if (!owner || !StrKey.isValidEd25519PublicKey(owner)) {
  throw new Error("--owner must be an ed25519 public key (G...)");
}
const config = loadNetwork(network);

const sourceFromIdentity = (name: string): Keypair =>
  Keypair.fromSecret(execFileSync("stellar", ["keys", "show", name], { encoding: "utf8" }).trim());

let source: Keypair;
if (values.source) {
  source = sourceFromIdentity(values.source);
} else if (network === TESTNET) {
  source = Keypair.random();
  await fundWithFriendbot(config, network, source.publicKey());
} else {
  throw new Error("--source is required outside testnet");
}

const { account, txHash, ledger } = await deployAccount({
  network,
  config,
  source,
  ownerPublicKey: owner,
});
const rpc = createRpc(config, network);
const wasmHash = await getContractWasmHash(rpc, account, { minLedger: ledger });
const defaultRule = await getContextRule(rpc, account, 0, { minLedger: ledger });

console.log(JSON.stringify({ network, account, owner, txHash, wasmHash, defaultRule }, null, 2));
