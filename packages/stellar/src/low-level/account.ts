import { type ChainId, required } from "@ambit-xyz/core";
import {
  Address,
  BASE_FEE,
  Operation,
  rpc,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarNetworkConfig } from "../network.js";
import type { InvokeServer } from "./auth.js";
import { ChainReadError, type ReadOptions, type Rpc, rpcServer } from "./rpc.js";
import { native, toHex, u32 } from "./scval.js";
import { type Signing, signerOf } from "./signing.js";

/** OpenZeppelin `Signer::External(verifier, key_data)` for an ed25519 key. */
export const ed25519ExternalSigner = (verifier: string, publicKey: string): xdr.ScVal =>
  xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    new Address(verifier).toScVal(),
    xdr.ScVal.scvBytes(Buffer.from(StrKey.decodeEd25519PublicKey(publicKey))),
  ]);

export type DeployResult = { account: string; txHash: string; ledger: number };

/**
 * Deploys the stock OpenZeppelin account build with one ed25519 owner signer and no policies.
 * The constructor creates only the Default rule (id 0). `source` pays the fee and is the deployer:
 * a Keypair, or an `OwnerSigner` whose key stays with the caller.
 */
export const deployAccount = async (opts: {
  network: ChainId;
  config: StellarNetworkConfig;
  source: Signing;
  ownerPublicKey: string;
  salt?: Buffer;
  /** The adapter's server, so its reads and writes share one. Defaults to `config.rpcUrl`'s. */
  server?: InvokeServer;
}): Promise<DeployResult> => {
  const { network, config } = opts;
  const source = signerOf(opts.source);
  const server = opts.server ?? rpcServer(config, network);
  const wasmHash = required(config.accountWasmHash, "accountWasmHash", network);
  const verifier = required(config.verifiers.ed25519, "verifiers.ed25519", network);

  const op = Operation.createCustomContract({
    address: new Address(source.address),
    wasmHash: Buffer.from(wasmHash, "hex"),
    salt: opts.salt ?? Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
    constructorArgs: [
      xdr.ScVal.scvVec([ed25519ExternalSigner(verifier, opts.ownerPublicKey)]),
      xdr.ScVal.scvMap([]),
    ],
  });

  const sourceAccount = await server.getAccount(source.address);
  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();

  const simulated = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulated)) {
    throw new Error(`deploy refused in simulation: ${simulated.error}`);
  }
  const prepared = rpc.assembleTransaction(tx, simulated).build();
  const signature = await source.sign(prepared.hash());
  prepared.addSignature(source.address, Buffer.from(signature).toString("base64"));
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`deploy rejected: ${sent.errorResult?.toXDR("base64") ?? "no result"}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`deploy failed: ${final.status} (${sent.hash})`);
  }
  if (!final.returnValue) throw new Error(`deploy returned no address (${sent.hash})`);
  return {
    account: Address.fromScVal(final.returnValue).toString(),
    txHash: sent.hash,
    ledger: final.ledger,
  };
};

/** `ContextRuleNotFound`: the rule ID was never used or the rule was removed. */
const CONTEXT_RULE_NOT_FOUND = 3000;

export type RuleSigner =
  | {
      kind: "External";
      verifier: string;
      keyData: string;
      /** The G-address of the key when the verifier is the network's ed25519 verifier. */
      publicKey: string | null;
    }
  | { kind: "Delegated"; address: string };

export type ContextType =
  | { kind: "Default" }
  | { kind: "CallContract"; contract: string }
  | { kind: "Other"; variant: string; args: unknown[] };

export type ContextRule = {
  id: number;
  name: string;
  contextType: ContextType;
  signers: RuleSigner[];
  /** In the order the account runs them. */
  policies: string[];
  /** Last ledger the rule matches, or null for no expiry. */
  validUntil: number | null;
};

type RawRule = {
  id: number;
  name: string;
  context_type: [string, ...unknown[]];
  signers: [string, string, Uint8Array?][];
  policies: string[];
  valid_until: number | null | undefined;
};

const decodeSigner = (raw: RawRule["signers"][number], ed25519Verifier: string | null) => {
  const [kind, address, keyData] = raw;
  if (kind === "Delegated") return { kind, address } as const;
  if (kind !== "External" || !keyData) throw new ChainReadError(`unknown signer kind: ${kind}`);
  const isEd25519 = address === ed25519Verifier && keyData.length === 32;
  return {
    kind,
    verifier: address,
    keyData: toHex(keyData),
    publicKey: isEd25519 ? StrKey.encodeEd25519PublicKey(keyData as Buffer) : null,
  } as const;
};

const decodeContextType = ([variant, ...args]: RawRule["context_type"]): ContextType => {
  if (variant === "Default") return { kind: "Default" };
  if (variant === "CallContract" && typeof args[0] === "string") {
    return { kind: "CallContract", contract: args[0] };
  }
  return { kind: "Other", variant, args };
};

/** Decodes a `ContextRule` returned by `get_context_rule` (OpenZeppelin v0.8.0). */
export const decodeContextRule = (value: xdr.ScVal, ed25519Verifier: string | null) => {
  const raw = native(value) as RawRule;
  const rule: ContextRule = {
    id: raw.id,
    name: raw.name,
    contextType: decodeContextType(raw.context_type),
    signers: raw.signers.map((s) => decodeSigner(s, ed25519Verifier)),
    policies: raw.policies,
    validUntil: raw.valid_until ?? null,
  };
  return rule;
};

/** SHA-256 of the WASM a contract runs, from its instance entry. */
export const getContractWasmHash = async (
  rpc: Rpc,
  contract: string,
  opts?: ReadOptions,
): Promise<string> => (await rpc.instance(contract, opts)).wasmHash;

export const getContextRulesCount = async (rpc: Rpc, account: string, opts?: ReadOptions) => {
  const res = await rpc.view(account, "get_context_rules_count", [], opts);
  if (!res.ok) throw new ChainReadError(`get_context_rules_count: ${res.error}`, res.codes);
  return native(res.value) as number;
};

/** One rule, or null if the ID was never used or the rule was removed. */
export const getContextRule = async (
  rpc: Rpc,
  account: string,
  id: number,
  opts?: ReadOptions,
): Promise<ContextRule | null> => {
  const res = await rpc.view(account, "get_context_rule", [u32(id)], opts);
  if (!res.ok) {
    if (res.codes.includes(CONTEXT_RULE_NOT_FOUND)) return null;
    throw new ChainReadError(`get_context_rule(${id}): ${res.error}`, res.codes);
  }
  return decodeContextRule(res.value, rpc.config.verifiers.ed25519);
};

/** A `u32` the account keeps in its instance storage under the key `[key]`, or 0 if unset. */
export const instanceU32 = (storage: xdr.ScMapEntry[], key: string): number => {
  const entry = storage.find((e) => {
    const k = native(e.key()) as unknown;
    return Array.isArray(k) && k.length === 1 && k[0] === key;
  });
  // The account stores no key until it is first written, and reads a missing one as 0.
  return entry ? (native(entry.val()) as number) : 0;
};
