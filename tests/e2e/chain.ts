// Network plumbing shared by the global setup and the test files.
import { appendFileSync, readFileSync } from "node:fs";
import { type ChainId, networkEntry, required } from "@ambit-xyz/core";
import { type StellarNetworkConfig, stellarConfig } from "@ambit-xyz/stellar";
import {
  BASE_FEE,
  type Keypair,
  rpc,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";

export const network: ChainId = "stellar:testnet";

/**
 * Only the endpoints and the passphrase come from `config/networks.json`. Every contract address
 * is replaced by one the global setup deploys, so a run never depends on what is already there.
 */
export const endpoints = (): StellarNetworkConfig => {
  const file = new URL("../../config/networks.json", import.meta.url);
  const config = stellarConfig(networkEntry(JSON.parse(readFileSync(file, "utf8")), network));
  return {
    ...config,
    assets: [],
    accountWasmHash: null,
    ambitPolicyWasmHash: null,
    verifiers: { ed25519: null, webauthn: null },
    policies: { spendingLimit: null, ambitPolicy: null },
  };
};

export const server = (config: StellarNetworkConfig) =>
  new rpc.Server(required(config.rpcUrl, "rpcUrl", network));

export const fund = async (config: StellarNetworkConfig, address: string) => {
  const url = required(config.friendbotUrl, "friendbotUrl", network);
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${url}?addr=${encodeURIComponent(address)}`);
    if (res.ok) break;
    if (attempt === 3) throw new Error(`friendbot failed: ${res.status} ${await res.text()}`);
    await sleep(5000 * attempt);
  }
  // Friendbot answers once the account exists, which the RPC server may not have seen yet.
  for (let attempt = 1; ; attempt++) {
    try {
      await server(config).getAccount(address);
      return;
    } catch (e) {
      if (attempt === 10) throw e;
      await sleep(2000);
    }
  }
};

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Sends a transaction and waits for it. Throws unless it succeeds. */
export const submit = async (
  config: StellarNetworkConfig,
  tx: Transaction,
  signers: Keypair[],
): Promise<rpc.Api.GetSuccessfulTransactionResponse> => {
  const s = server(config);
  for (const key of signers) tx.sign(key);
  const sent = await s.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`rejected: ${sent.errorResult?.result().switch().name ?? "unknown"}`);
  }
  const final = await s.pollTransaction(sent.hash, { attempts: 60 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${final.status} (${sent.hash})`);
  }
  return final;
};

/** Builds, prepares when it is a contract call, signs with `signers` and sends `ops`. */
export const send = async (
  config: StellarNetworkConfig,
  source: Keypair,
  ops: xdr.Operation[],
  signers: Keypair[] = [source],
) => {
  const s = server(config);
  const builder = new TransactionBuilder(await s.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  }).setTimeout(120);
  for (const op of ops) builder.addOperation(op);
  const tx = builder.build();
  return submit(config, ops.some(isSoroban) ? await s.prepareTransaction(tx) : tx, signers);
};

const SOROBAN_OPS = new Set(["invokeHostFunction", "extendFootprintTtl", "restoreFootprint"]);
const isSoroban = (op: xdr.Operation) => SOROBAN_OPS.has(op.body().switch().name);

export const latestLedger = async (config: StellarNetworkConfig) =>
  (await server(config).getLatestLedger()).sequence;

/** Waits until the network has closed a ledger past `ledger`. */
export const waitPast = async (config: StellarNetworkConfig, ledger: number) => {
  while ((await latestLedger(config)) <= ledger) await sleep(2500);
};

export const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

/** Adds text to the GitHub job summary when running in Actions, and to the log either way. */
export const record = (text: string) => {
  console.log(text);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${text}\n`);
};

/** A markdown list item, linked to the transaction when there is one. */
export const item = (text: string, hash?: string) =>
  hash ? `- ${text}: [${hash.slice(0, 8)}](${explorer(hash)})` : `- ${text}`;
