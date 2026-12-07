import { type ChainId, required } from "@ambit/core";
import {
  Address,
  BASE_FEE,
  hash,
  type Keypair,
  Operation,
  rpc,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarNetworkConfig } from "../network.js";
import { ChainReadError, type ReadOptions, type Rpc } from "./rpc.js";
import { addr, i128, native, struct, toHex, u32 } from "./scval.js";

export const sha256Hex = (data: Buffer): string => hash(data).toString("hex");

const send = async (
  server: rpc.Server,
  config: StellarNetworkConfig,
  source: Keypair,
  op: xdr.Operation,
): Promise<rpc.Api.GetSuccessfulTransactionResponse & { hash: string }> => {
  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(source);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`rejected: ${sent.errorResult?.toXDR("base64") ?? "no result"}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`failed: ${final.status} (${sent.hash})`);
  }
  return { ...final, hash: sent.hash };
};

export type PolicyDeployment = {
  address: string;
  wasmHash: string;
  uploadTx: string;
  deployTx: string;
};

/**
 * Uploads the `ambit-policy` WASM and creates one new instance of it. The contract has no
 * constructor, no admin and no upgrade function, so each call is a new, independent deployment.
 */
export const deployPolicy = async (opts: {
  network: ChainId;
  config: StellarNetworkConfig;
  source: Keypair;
  wasm: Buffer;
}): Promise<PolicyDeployment> => {
  const server = new rpc.Server(required(opts.config.rpcUrl, "rpcUrl", opts.network));
  const wasmHash = sha256Hex(opts.wasm);

  const upload = await send(
    server,
    opts.config,
    opts.source,
    Operation.uploadContractWasm({ wasm: opts.wasm }),
  );
  const deploy = await send(
    server,
    opts.config,
    opts.source,
    Operation.createCustomContract({
      address: new Address(opts.source.publicKey()),
      wasmHash: Buffer.from(wasmHash, "hex"),
      salt: Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
    }),
  );
  if (!deploy.returnValue) throw new Error(`deploy returned no address (${deploy.hash})`);
  return {
    address: Address.fromScVal(deploy.returnValue).toString(),
    wasmHash,
    uploadTx: upload.hash,
    deployTx: deploy.hash,
  };
};

/** `AmbitParams` as the policy's `install` expects it. */
export const ambitParams = (p: {
  mandateHash: Buffer;
  maxPerPayment: bigint;
  payees: string[];
}): xdr.ScVal =>
  struct({
    mandate_hash: xdr.ScVal.scvBytes(p.mandateHash),
    max_per_payment: i128(p.maxPerPayment),
    payees: xdr.ScVal.scvVec(p.payees.map(addr)),
  });

/** `SpendingLimitAccountParams` for the stock spending-limit policy. */
export const spendingLimitParams = (limit: bigint, periodLedgers: number): xdr.ScVal =>
  struct({ period_ledgers: u32(periodLedgers), spending_limit: i128(limit) });

/** `SmartAccountNotInstalled`: the spending limit is not on this rule. */
const SPENDING_LIMIT_NOT_INSTALLED = 3220;

/** What `ambit-policy` stores for a rule at install. */
export type AmbitConfig = {
  mandateHash: string;
  maxPerPayment: bigint;
  payees: string[];
};

export type SpendingEntry = { amount: bigint; ledger: number };

export type SpendingLimitData = {
  spendingLimit: bigint;
  periodLedgers: number;
  /** Oldest first. May still hold entries older than the window, see `cachedTotalSpent`. */
  history: SpendingEntry[];
  /**
   * The policy's own running total. It only drops expired entries when a payment runs, so between
   * payments it can include amounts that have left the window. Compute the window from `history`.
   */
  cachedTotalSpent: bigint;
};

type PolicyOptions = ReadOptions & {
  /** The policy contract to read. Defaults to the one in the network config. */
  policy?: string;
};

/** `ambit-policy.get_config(account, rule_id)`, or null if it is not installed on the rule. */
export const getAmbitConfig = async (
  rpc: Rpc,
  account: string,
  ruleId: number,
  opts: PolicyOptions = {},
): Promise<AmbitConfig | null> => {
  const { policies } = rpc.config;
  const { network } = rpc;
  const policy = opts.policy ?? required(policies.ambitPolicy, "policies.ambitPolicy", network);
  const res = await rpc.view(policy, "get_config", [addr(account), u32(ruleId)], opts);
  if (!res.ok) throw new ChainReadError(`get_config: ${res.error}`, res.codes);
  const raw = native(res.value) as {
    mandate_hash: Uint8Array;
    max_per_payment: bigint;
    payees: string[];
  } | null;
  if (!raw) return null;
  return {
    mandateHash: toHex(raw.mandate_hash),
    maxPerPayment: raw.max_per_payment,
    payees: raw.payees,
  };
};

/** `spending-limit.get_spending_limit_data(rule_id, account)`, or null if it is not installed. */
export const getSpendingLimitData = async (
  rpc: Rpc,
  account: string,
  ruleId: number,
  opts: PolicyOptions = {},
): Promise<SpendingLimitData | null> => {
  const { policies } = rpc.config;
  const { network } = rpc;
  const policy = opts.policy ?? required(policies.spendingLimit, "policies.spendingLimit", network);
  const res = await rpc.view(policy, "get_spending_limit_data", [u32(ruleId), addr(account)], opts);
  if (!res.ok) {
    if (res.codes.includes(SPENDING_LIMIT_NOT_INSTALLED)) return null;
    throw new ChainReadError(`get_spending_limit_data: ${res.error}`, res.codes);
  }
  const raw = native(res.value) as {
    spending_limit: bigint;
    period_ledgers: number;
    spending_history: { amount: bigint; ledger_sequence: number }[];
    cached_total_spent: bigint;
  };
  return {
    spendingLimit: raw.spending_limit,
    periodLedgers: raw.period_ledgers,
    history: raw.spending_history.map((e) => ({ amount: e.amount, ledger: e.ledger_sequence })),
    cachedTotalSpent: raw.cached_total_spent,
  };
};

/**
 * `ambit-policy.check_payment(account, rule_id, to, amount)`: 0 if the policy would allow the
 * payment, otherwise its error code. Covers only `ambit-policy`, not the spending limit.
 */
export const checkPayment = async (
  rpc: Rpc,
  account: string,
  ruleId: number,
  to: string,
  amount: bigint,
  opts: PolicyOptions = {},
): Promise<number> => {
  const { policies } = rpc.config;
  const { network } = rpc;
  const policy = opts.policy ?? required(policies.ambitPolicy, "policies.ambitPolicy", network);
  const args = [addr(account), u32(ruleId), addr(to), i128(amount)];
  const res = await rpc.view(policy, "check_payment", args, opts);
  if (!res.ok) throw new ChainReadError(`check_payment: ${res.error}`, res.codes);
  return native(res.value) as number;
};
