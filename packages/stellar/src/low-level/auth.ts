// Calls into contracts that need a smart account's approval, signed the OpenZeppelin v0.8.0 way.
//
// The flow is two simulations. The first records which auth entries the call needs. The entries
// for the smart account are signed, then the second simulation runs `__check_auth` for real
// (verifier and policies included) and returns the footprint the transaction needs.

import { type ChainError, type ChainId, type OwnerSigner, required } from "@ambit/core";
import {
  Address,
  BASE_FEE,
  hash,
  type Keypair,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarNetworkConfig } from "../network.js";
import { ed25519ExternalSigner } from "./account.js";
import { chainErrors, contractErrorCodes } from "./rpc.js";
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
    };

const simulationFailure = (sim: rpc.Api.SimulateTransactionErrorResponse): InvokeResult => ({
  ok: false,
  stage: "simulate",
  error: sim.error,
  codes: contractErrorCodes(sim.events ?? []),
  errors: chainErrors(sim.events ?? []),
  transient: false,
  maybeApplied: false,
});

/** How long a transaction `invoke` builds stays valid. After that it can no longer land. */
export const TX_TIMEOUT_SECONDS = 120;

// Transaction results that mean the network did not take the transaction, not that it failed.
const RETRYABLE_RESULTS = new Set(["txBadSeq", "txTooLate", "txInsufficientFee"]);

/**
 * Calls `contract.fn(args)` from `source`, which pays the fee. Auth entries for
 * `signer.account` are signed by `signer`. Any other entry is left as simulation returned it,
 * which works when it is the transaction source's own authorization.
 */
export const invoke = async (opts: {
  network: ChainId;
  config: StellarNetworkConfig;
  source: Signing;
  contract: string;
  fn: string;
  args: xdr.ScVal[];
  signer?: AccountSigner;
}): Promise<InvokeResult> => {
  const { config } = opts;
  const source = signerOf(opts.source);
  const server = new rpc.Server(required(config.rpcUrl, "rpcUrl", opts.network));
  const call = { contract: opts.contract, function: opts.fn, args: opts.args };
  const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(await server.getAccount(source.address), {
      fee: BASE_FEE,
      networkPassphrase: config.networkPassphrase,
    })
      .addOperation(Operation.invokeContractFunction({ ...call, ...(auth ? { auth } : {}) }))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

  const recorded = await server.simulateTransaction(await build());
  if (rpc.Api.isSimulationError(recorded)) return simulationFailure(recorded);
  const entries = recorded.result?.auth ?? [];
  if (opts.signer) {
    const expiration = (await server.getLatestLedger()).sequence + 60;
    for (const entry of entries.filter(isEntryFor(opts.signer.account))) {
      await signAccountEntry(entry, opts.signer, config.networkPassphrase, expiration);
    }
  }

  const tx = await build(entries);
  const enforced = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(enforced)) return simulationFailure(enforced);
  const assembled = rpc.assembleTransaction(tx, enforced).build();
  const signature = await source.sign(assembled.hash());
  assembled.addSignature(source.address, Buffer.from(signature).toString("base64"));
  const sent = await server.sendTransaction(assembled);
  if (sent.status === "TRY_AGAIN_LATER") {
    const fail = { codes: [], errors: [], transient: true, maybeApplied: false };
    return { ok: false, stage: "submit", error: "TRY_AGAIN_LATER", ...fail };
  }
  if (sent.status === "ERROR") {
    const result = sent.errorResult?.result().switch().name ?? "rejected";
    const fail = {
      codes: [],
      errors: [],
      transient: RETRYABLE_RESULTS.has(result),
      maybeApplied: false,
    };
    return { ok: false, stage: "submit", error: result, ...fail };
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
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
    };
  }
  const returnValue = final.returnValue ? scValToNative(final.returnValue) : undefined;
  return { ok: true, hash: sent.hash, ledger: final.ledger, returnValue };
};
