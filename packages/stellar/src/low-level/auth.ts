// Calls into contracts that need a smart account's approval, signed the OpenZeppelin v0.8.0 way.
//
// The flow is two simulations. The first records which auth entries the call needs. The entry for
// the smart account is checked and signed, then the second simulation runs `__check_auth` for real
// (verifier and policies included) and returns the footprint the transaction needs.

import type { ChainError, ChainId, OwnerSigner } from "@ambit-xyz/core";
import {
  Address,
  BASE_FEE,
  hash,
  type Keypair,
  Operation,
  rpc,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarNetworkConfig } from "../network.js";
import { ed25519ExternalSigner } from "./account.js";
import { chainErrors, contractErrorCodes, rpcServer } from "./rpc.js";
import { addr, struct, u32 } from "./scval.js";

const sha256 = (data: Buffer): Buffer => hash(data);

/** A key that signs: a Keypair held here, or an `OwnerSigner` whose key stays with the caller. */
export type Signing = Keypair | OwnerSigner;

const signerOf = (key: Signing): OwnerSigner =>
  "address" in key
    ? key
    : { address: key.publicKey(), sign: async (message) => key.sign(Buffer.from(message)) };

/**
 * An ed25519 key that is an External signer on `account`, used under the rules `ruleIds`.
 * Without `key`, the entry selects the rules with an empty signer map, which anyone can build.
 * That is only useful to check that an account refuses it.
 */
export type AccountSigner = {
  account: string;
  key?: Signing;
  verifier: string;
  ruleIds: number[];
};

/**
 * Signs one auth entry for a smart account. The host gives `__check_auth` a payload hash. An
 * OpenZeppelin External signer does not sign that hash directly but the hash of
 * `AuthDigestPreimage { account, context_rule_ids, signature_payload }`, which binds the
 * signature to this account and to the rules the signer chose.
 */
export const signAccountEntry = async (
  entry: xdr.SorobanAuthorizationEntry,
  signer: AccountSigner,
  networkPassphrase: string,
  expirationLedger: number,
): Promise<void> => {
  const creds = entry.credentials().address();
  creds.signatureExpirationLedger(expirationLedger);
  const signaturePayload = sha256(
    xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: sha256(Buffer.from(networkPassphrase)),
        nonce: creds.nonce(),
        signatureExpirationLedger: expirationLedger,
        invocation: entry.rootInvocation(),
      }),
    ).toXDR(),
  );
  const ruleIds = xdr.ScVal.scvVec(signer.ruleIds.map(u32));
  const digest = sha256(
    struct({
      account: addr(signer.account),
      context_rule_ids: ruleIds,
      signature_payload: xdr.ScVal.scvBytes(signaturePayload),
    }).toXDR(),
  );
  const key = signer.key ? signerOf(signer.key) : null;
  const signers = key
    ? [
        new xdr.ScMapEntry({
          key: ed25519ExternalSigner(signer.verifier, key.address),
          val: xdr.ScVal.scvBytes(Buffer.from(await key.sign(digest))),
        }),
      ]
    : [];
  creds.signature(struct({ context_rule_ids: ruleIds, signers: xdr.ScVal.scvMap(signers) }));
};

const isEntryFor = (account: string) => (e: xdr.SorobanAuthorizationEntry) =>
  e.credentials().switch() === xdr.SorobanCredentialsType.sorobanCredentialsAddress() &&
  Address.fromScAddress(e.credentials().address().address()).toString() === account;

/** One contract call: what a transaction runs, and what an auth entry may authorize. */
export type ContractCall = { contract: string; fn: string; args: xdr.ScVal[] };

/**
 * The one auth entry `account` must sign for `call`, or why it is refused.
 *
 * The entries come from the RPC's simulation, and the RPC is not trusted with the keys. A signed
 * entry with address credentials is valid in any transaction until it expires, so an entry for
 * another call (a rule with another signer, an upgrade, a transfer) would hand that call to
 * whoever holds the entry. The transaction signature approves every entry with source-account
 * credentials, so the RPC must add none. The simulation must therefore ask for exactly one entry:
 * the account's, for exactly this call, with no call under it. The calls Ambit makes need nothing
 * more: a policy that asks for the account's approval is called by the account itself, which
 * approves it without an entry.
 */
export const entryToSign = (
  entries: readonly xdr.SorobanAuthorizationEntry[],
  account: string,
  call: ContractCall,
): xdr.SorobanAuthorizationEntry | string => {
  const [entry] = entries;
  if (entries.length !== 1 || !entry || !isEntryFor(account)(entry)) {
    const mine = entries.filter(isEntryFor(account)).length;
    return `the simulation asks for ${entries.length} authorizations, ${mine} by ${account}, not exactly 1 by ${account}`;
  }
  const what = `${call.contract}.${call.fn}`;
  const root = entry.rootInvocation();
  const fn = root.function();
  if (fn.switch() !== xdr.SorobanAuthorizedFunctionType.sorobanAuthorizedFunctionTypeContractFn()) {
    return `the simulation asks ${account} to authorize a contract creation, not ${what}`;
  }
  const asked = fn.contractFn();
  const contract = Address.fromScAddress(asked.contractAddress()).toString();
  const name = asked.functionName().toString();
  if (contract !== call.contract || name !== call.fn) {
    return `the simulation asks ${account} to authorize ${contract}.${name}, not ${what}`;
  }
  const args = asked.args();
  const same =
    args.length === call.args.length &&
    args.every((arg, i) => arg.toXDR("base64") === call.args[i]?.toXDR("base64"));
  if (!same) return `the simulation asks ${account} to authorize ${what} with other arguments`;
  const under = root.subInvocations().length;
  if (under > 0) {
    return `the simulation asks ${account} to authorize ${what} with ${under} more calls under it`;
  }
  return entry;
};

export type InvokeResult =
  | { ok: true; hash: string; ledger: number; returnValue: unknown }
  /**
   * `codes` are the contract error codes raised during simulation, innermost first. A refusal
   * inside `__check_auth` reaches the caller only as `Error(Auth, InvalidAction)`. The policy's
   * own code is in the diagnostic events, which is where these come from.
   */
  | {
      ok: false;
      stage: "simulate" | "submit";
      error: string;
      codes: number[];
      /** The same errors with the contract that raised each, for `refusalReason`. */
      errors: ChainError[];
      /**
       * Worth sending again: the network did not take it (timeout, expired, bad sequence, busy).
       * A refusal by a contract is not: it would be refused again.
       */
      transient: boolean;
      /** The transaction may have been applied after all: read the chain before sending again. */
      maybeApplied: boolean;
      /** The transaction's hash, once the network took it. */
      hash?: string;
    };

type Failure = Extract<InvokeResult, { ok: false }>;

const simulationFailure = (sim: rpc.Api.SimulateTransactionErrorResponse): Failure => ({
  ok: false,
  stage: "simulate",
  error: sim.error,
  codes: contractErrorCodes(sim.events ?? []),
  errors: chainErrors(sim.events ?? []),
  transient: false,
  maybeApplied: false,
});

/** A failure with no chain error behind it. */
const failed = (
  stage: Failure["stage"],
  error: string,
  flags: Pick<Failure, "transient" | "maybeApplied" | "hash">,
): Failure => ({ ok: false, stage, error, codes: [], errors: [], ...flags });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How long a transaction `invoke` builds stays valid. After that it can no longer land. */
export const TX_TIMEOUT_SECONDS = 120;

/** Ledgers a signed auth entry stays valid for, from the latest ledger. */
const SIGNATURE_LEDGERS = 60;

// Transaction results that mean the network did not take the transaction, not that it failed.
const RETRYABLE_RESULTS = new Set(["txBadSeq", "txTooLate", "txInsufficientFee"]);

/** What `invoke` needs from the RPC server. */
export type InvokeServer = Pick<
  rpc.Server,
  "getAccount" | "getLatestLedger" | "simulateTransaction" | "sendTransaction" | "pollTransaction"
>;

type CallOptions = ContractCall & {
  network: ChainId;
  config: StellarNetworkConfig;
  /** The adapter's server, so its reads and writes share one. Defaults to `config.rpcUrl`'s. */
  server?: InvokeServer;
};

/** The transaction that runs the call from `source`, with the given auth entries. */
const builder =
  (server: InvokeServer, opts: CallOptions, source: string) =>
  async (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(await server.getAccount(source), {
      fee: BASE_FEE,
      networkPassphrase: opts.config.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: opts.contract,
          function: opts.fn,
          args: opts.args,
          ...(auth ? { auth } : {}),
        }),
      )
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

/**
 * Calls `contract.fn(args)` from `source`, which pays the fee. With `signer`, the simulation must
 * ask for one auth entry only, by `signer.account` for this very call (`entryToSign`), and
 * `signer` signs it; anything else is refused before signing. Without `signer`, the entries are
 * left as simulation returned them, which works when they are the transaction source's own.
 *
 * A network error is returned, not thrown: one before the transaction is sent cannot have landed,
 * one while sending or waiting may have (`maybeApplied`).
 */
export const invoke = async (
  opts: CallOptions & { source: Signing; signer?: AccountSigner },
): Promise<InvokeResult> => {
  const source = signerOf(opts.source);
  const server = opts.server ?? rpcServer(opts.config, opts.network);
  let prepared: Transaction | Failure;
  try {
    prepared = await prepare(server, opts, source);
  } catch (e) {
    prepared = failed("simulate", message(e), { transient: true, maybeApplied: false });
  }
  return "ok" in prepared ? prepared : submit(server, prepared);
};

/** The signed transaction, or why there is none. Nothing is sent. */
const prepare = async (
  server: InvokeServer,
  opts: CallOptions & { signer?: AccountSigner },
  source: OwnerSigner,
): Promise<Transaction | Failure> => {
  const build = builder(server, opts, source.address);
  const recorded = await server.simulateTransaction(await build());
  if (rpc.Api.isSimulationError(recorded)) return simulationFailure(recorded);
  const entries = recorded.result?.auth ?? [];
  if (opts.signer) {
    const entry = entryToSign(entries, opts.signer.account, opts);
    if (typeof entry === "string") {
      return failed("simulate", `refused to sign: ${entry}`, {
        transient: false,
        maybeApplied: false,
      });
    }
    const expiration = (await server.getLatestLedger()).sequence + SIGNATURE_LEDGERS;
    await signAccountEntry(entry, opts.signer, opts.config.networkPassphrase, expiration);
  }
  const tx = await build(entries);
  const enforced = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(enforced)) return simulationFailure(enforced);
  const assembled = rpc.assembleTransaction(tx, enforced).build();
  const signature = await source.sign(assembled.hash());
  assembled.addSignature(source.address, Buffer.from(signature).toString("base64"));
  return assembled;
};

const submit = async (server: InvokeServer, tx: Transaction): Promise<InvokeResult> => {
  let sent: Awaited<ReturnType<InvokeServer["sendTransaction"]>>;
  try {
    sent = await server.sendTransaction(tx);
  } catch (e) {
    // The network may have taken it before the answer was lost.
    return failed("submit", message(e), { transient: true, maybeApplied: true });
  }
  if (sent.status === "TRY_AGAIN_LATER") {
    return failed("submit", "TRY_AGAIN_LATER", { transient: true, maybeApplied: false });
  }
  if (sent.status === "ERROR") {
    const result = sent.errorResult?.result().switch().name ?? "rejected";
    return failed("submit", result, {
      transient: RETRYABLE_RESULTS.has(result),
      maybeApplied: false,
    });
  }
  let polled: Awaited<ReturnType<InvokeServer["pollTransaction"]>>;
  try {
    polled = await server.pollTransaction(sent.hash, { attempts: 30 });
  } catch (e) {
    return failed("submit", `${message(e)} (${sent.hash})`, {
      transient: true,
      maybeApplied: true,
      hash: sent.hash,
    });
  }
  const final = polled;
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    // NOT_FOUND after polling: the network accepted it but it has not shown up. It may still land.
    const notFound = final.status === rpc.Api.GetTransactionStatus.NOT_FOUND;
    // A transaction that failed on the ledger carries its errors, as simulation does, when the
    // RPC server keeps diagnostic events.
    const events = notFound ? [] : (final.diagnosticEventsXdr ?? []);
    return {
      ok: false,
      stage: "submit",
      error: `${final.status} (${sent.hash})`,
      codes: contractErrorCodes(events),
      errors: chainErrors(events),
      transient: notFound,
      maybeApplied: notFound,
      hash: sent.hash,
    };
  }
  const returnValue = final.returnValue ? scValToNative(final.returnValue) : undefined;
  return { ok: true, hash: sent.hash, ledger: final.ledger, returnValue };
};
