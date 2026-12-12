// One test file's world: fresh keys, a stock smart account, a token the owner issues, and a
// mandate installed through the adapter. The contracts come from the global setup.
//
// The agent only signs. A separate submitter account pays the fees, as a facilitator would.
import { type CheckReason, explainRefusal, preCheck, type RefusalReason } from "@ambit-xyz/core";
import { fromBaseUnits, mandateHash } from "@ambit-xyz/mandate";
import {
  type CompiledMandate,
  keypairSigner,
  type StellarNetworkConfig,
  stellar,
} from "@ambit-xyz/stellar";
import {
  type AccountSigner,
  addr,
  chainErrors,
  deployAccount,
  type InvokeResult,
  i128,
  invoke,
  type Signing,
  signAccountEntry,
} from "@ambit-xyz/stellar/low-level";
import {
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  rpc,
  SorobanDataBuilder,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { expect } from "vitest";
import { fund, item, network, record, send, server } from "./chain.js";

export const UNIT = 10_000_000n;
const DEFAULT_RULE = 0;

export type WorldOptions = {
  /** Mandate limits, in whole units. */
  limits?: { maxPerPayment: string; maxPerPeriod: string; period: "1h" | "1d" | "7d" | "30d" };
  /** How long the mandate is valid for. Defaults to a day. */
  validForSeconds?: number;
  /**
   * Replaces the compiled period length, so a test can see a window pass in minutes. The mandate
   * file still says `limits.period`, which only the period cap on the chain is shortened from.
   */
  periodLedgers?: number;
  /** Also issue a second token, held by the account but not covered by the mandate. */
  otherToken?: boolean;
};

/** A contract call the agent (or `key`) authorizes for the account under `ruleIds`. */
export type Call = {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
  ruleIds?: number[];
  /** Defaults to the agent. `null` signs with an empty signer map. */
  key?: Signing | null;
};

export type Refusal = {
  /** Shown in the job summary. */
  label: string;
  /** Which contract raises the code. */
  from: "account" | "ambitPolicy" | "spendingLimit";
  code: number;
  reason: RefusalReason;
  /** What the pre-check says about the same payment, for transfers of the mandate's asset. */
  check?: { amount: bigint; to: string; asset?: string; reason: CheckReason };
  /** State that must be the same after the failed transaction: balances, allowances, rules. */
  unchanged: () => Promise<unknown>;
};

const copy = (entry: xdr.SorobanAuthorizationEntry) =>
  xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());

const isEntryFor = (account: string) => (e: xdr.SorobanAuthorizationEntry) =>
  e.credentials().switch() === xdr.SorobanCredentialsType.sorobanCredentialsAddress() &&
  scValToNative(xdr.ScVal.scvAddress(e.credentials().address().address())) === account;

/**
 * `title` heads the file's section of the job summary. Files run side by side, so each world
 * keeps its lines and writes them in one piece when `report` is called.
 */
export const createWorld = async (
  base: StellarNetworkConfig,
  title: string,
  opts: WorldOptions = {},
) => {
  const lines: string[] = [];
  const note = (text: string, hash?: string) => lines.push(item(text, hash));
  const report = () => record(`\n### ${title}\n\n${lines.join("\n")}`);
  const units = (amount: bigint) => `${fromBaseUnits(amount, 7)} E2E`;
  const owner = Keypair.random();
  const agent = Keypair.random();
  const submitter = Keypair.random();
  const payeeKey = Keypair.random();
  const strangerKey = Keypair.random();
  const payee = payeeKey.publicKey();
  const stranger = strangerKey.publicKey();
  const verifier = base.verifiers.ed25519 as string;

  const asset = new Asset("E2E", owner.publicKey());
  const other = new Asset("E2EB", owner.publicKey());
  const token = asset.contractId(base.networkPassphrase);
  const otherToken = other.contractId(base.networkPassphrase);
  const assets = opts.otherToken ? [asset, other] : [asset];
  const config: StellarNetworkConfig = {
    ...base,
    assets: [
      { symbol: "E2E", contract: token, decimals: 7 },
      ...(opts.otherToken ? [{ symbol: "E2EB", contract: otherToken, decimals: 7 }] : []),
    ],
  };

  // The owner funds the others, so friendbot is asked once per file.
  await fund(base, owner.publicKey());
  await send(
    config,
    owner,
    [
      Operation.createAccount({ destination: submitter.publicKey(), startingBalance: "2000" }),
      Operation.createAccount({ destination: payee, startingBalance: "50" }),
      Operation.createAccount({ destination: stranger, startingBalance: "50" }),
      ...[payee, stranger].flatMap((source) =>
        assets.map((a) => Operation.changeTrust({ asset: a, source })),
      ),
    ],
    [owner, payeeKey, strangerKey],
  );
  for (const a of assets) {
    await send(config, owner, [Operation.createStellarAssetContract({ asset: a })]);
  }
  const { account } = await deployAccount({
    network,
    config,
    source: owner,
    ownerPublicKey: owner.publicKey(),
  });

  const adapter = stellar({ network, config });
  const ownerSigner = keypairSigner(owner.secret());
  const asOwner: AccountSigner = { account, key: owner, verifier, ruleIds: [DEFAULT_RULE] };

  /** Mints `amount` of `contract` to `to`; the owner is the issuer. */
  const mint = async (to: string, amount: bigint, contract = token) => {
    const res = await invoke({
      network,
      config,
      source: owner,
      contract,
      fn: "mint",
      args: [addr(to), i128(amount)],
    });
    if (!res.ok) throw new Error(`mint: ${res.error}`);
  };
  await mint(account, 1000n * UNIT);
  if (opts.otherToken) await mint(account, 1000n * UNIT, otherToken);

  const now = new Date();
  const validFor = opts.validForSeconds ?? 86_400;
  const mandate = {
    version: "ambit-mandate/0",
    id: `e2e-${agent.publicKey().slice(1, 9).toLowerCase()}`,
    network,
    account,
    agent: { label: "e2e-agent", signer: { type: "ed25519", publicKey: agent.publicKey() } },
    asset: { symbol: "E2E", contract: token },
    limits: opts.limits ?? { maxPerPayment: "10", maxPerPeriod: "25", period: "1h" },
    payees: [payee],
    validUntil: new Date(now.getTime() + validFor * 1000).toISOString().replace(/\.\d+Z$/, "Z"),
    description: "End-to-end test",
  };
  const compiled = adapter.compile(mandate, await adapter.currentPosition());
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
  const c = compiled.compiled as CompiledMandate;
  const installed = await adapter.installMandate(
    opts.periodLedgers
      ? {
          ...c,
          spendingLimitParams: { ...c.spendingLimitParams, periodLedgers: opts.periodLedgers },
        }
      : c,
    ownerSigner,
  );
  const ruleRef = installed.ruleRef;
  // `add_context_rule`, then `add_policy` for the period cap.
  const [addRule, addLimit] = installed.txHashes;
  note(`owner added the mandate as rule ${ruleRef}`, addRule);
  note("owner added its period cap", addLimit);
  const ruleId = Number(ruleRef);

  const signerFor = (call: Call): AccountSigner => ({
    account,
    ...(call.key === null ? {} : { key: call.key ?? agent }),
    verifier,
    ruleIds: call.ruleIds ?? [ruleId],
  });

  /** Sends `call` the way an agent would: simulate, sign, submit. */
  const run = (call: Call): Promise<InvokeResult> =>
    invoke({
      network,
      config,
      source: submitter,
      contract: call.contract,
      fn: call.fn,
      args: call.args,
      signer: signerFor(call),
    });

  const transfer = (amount: bigint, to = payee, contract = token): Call => ({
    contract,
    fn: "transfer",
    args: [addr(account), addr(to), i128(amount)],
  });

  /** A payment the mandate allows. Returns the ledger it ran at. */
  const pay = async (amount: bigint, to = payee) => {
    const res = await run(transfer(amount, to));
    if (!res.ok) throw new Error(`payment refused: ${res.error} ${JSON.stringify(res.codes)}`);
    note(`agent paid ${units(amount)} to ${to === payee ? "the listed payee" : to}`, res.hash);
    return res.ledger;
  };

  /** A read-only call, answered by simulation. */
  const view = async (contract: string, fn: string, args: xdr.ScVal[]) => {
    const sim = await server(config).simulateTransaction(
      new TransactionBuilder(await server(config).getAccount(submitter.publicKey()), {
        fee: BASE_FEE,
        networkPassphrase: config.networkPassphrase,
      })
        .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
        .setTimeout(30)
        .build(),
    );
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: ${sim.error}`);
    return scValToNative(sim.result?.retval as xdr.ScVal);
  };
  const balance = async (who: string, contract = token) =>
    (await view(contract, "balance", [addr(who)])) as bigint;

  const check = async (amount: bigint, to = payee, asset = token) => {
    const onChain = await adapter.readMandate(account, ruleRef);
    const { position } = await adapter.currentPosition();
    return preCheck({
      mandate: onChain,
      payment: { network, asset, to, amount },
      position: position + 1,
      localHash: mandateHash(mandate as never),
    });
  };

  const op = (call: Call, auth?: xdr.SorobanAuthorizationEntry[]) =>
    Operation.invokeContractFunction({
      contract: call.contract,
      function: call.fn,
      args: call.args,
      ...(auth ? { auth } : {}),
    });
  const build = async (call: Call, auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(await server(config).getAccount(submitter.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase: config.networkPassphrase,
    })
      .addOperation(op(call, auth))
      .setTimeout(120)
      .build();

  /** Simulates `call` with the account's entries signed by `signer`. */
  const simulate = async (call: Call, signer: AccountSigner) => {
    const s = server(config);
    const recorded = await s.simulateTransaction(await build(call));
    if (rpc.Api.isSimulationError(recorded)) throw new Error(`recording: ${recorded.error}`);
    const entries = (recorded.result?.auth ?? []).map(copy);
    const expiration = (await s.getLatestLedger()).sequence + 60;
    for (const entry of entries.filter(isEntryFor(account))) {
      await signAccountEntry(entry, signer, config.networkPassphrase, expiration);
    }
    const enforced = await s.simulateTransaction(await build(call, entries));
    return { recorded, entries, enforced };
  };

  // The footprint of an agent payment the mandate allows, taken while the rule is in place. A
  // refused call reads the same rule and policy entries, including after the rule is gone.
  const allowed = await simulate(transfer(1n), signerFor(transfer(1n)));
  if (rpc.Api.isSimulationError(allowed.enforced)) {
    throw new Error(`allowed payment refused: ${allowed.enforced.error}`);
  }
  const template = allowed.enforced.transactionData.build();

  /**
   * Submits `call` although simulation refuses it, so the refusal is on the ledger. Simulation
   * returns no footprint for a refused call, so the transaction gets the union of three: the
   * call recorded without auth, the same call authorized by the owner on the Default rule, and an
   * allowed agent payment.
   */
  const force = async (call: Call) => {
    const { recorded, entries } = await simulate(call, signerFor(call));
    const owner = await simulate(call, asOwner);
    if (rpc.Api.isSimulationError(owner.enforced)) {
      throw new Error(`the owner cannot make this call either: ${owner.enforced.error}`);
    }
    const parts = [recorded.transactionData.build(), owner.enforced.transactionData.build()];
    parts.push(template);

    const readOnly = new Map<string, xdr.LedgerKey>();
    const readWrite = new Map<string, xdr.LedgerKey>();
    for (const part of parts) {
      const fp = part.resources().footprint();
      for (const k of fp.readWrite()) readWrite.set(k.toXDR("base64"), k);
      for (const k of fp.readOnly()) readOnly.set(k.toXDR("base64"), k);
    }
    for (const k of readWrite.keys()) readOnly.delete(k);
    const most = (f: (r: xdr.SorobanResources) => number) =>
      Math.max(...parts.map((p) => f(p.resources())));
    const data = new SorobanDataBuilder()
      .setFootprint([...readOnly.values()], [...readWrite.values()])
      .setResources(
        Math.min(2 * most((r) => r.instructions()), 100_000_000),
        Math.min(2 * most((r) => r.diskReadBytes()) + 10_000, 200_000),
        Math.min(2 * most((r) => r.writeBytes()) + 10_000, 132_000),
      )
      // Only what the transaction uses is charged; the rest of the declared fee is refunded.
      .setResourceFee(50_000_000)
      .build();

    const tx = new TransactionBuilder(await server(config).getAccount(submitter.publicKey()), {
      fee: "10000",
      networkPassphrase: config.networkPassphrase,
    })
      .addOperation(op(call, entries))
      .setSorobanData(data)
      .setTimeout(120)
      .build();
    tx.sign(submitter);
    const s = server(config);
    const sent = await s.sendTransaction(tx);
    if (sent.status !== "PENDING") {
      throw new Error(`not accepted: ${sent.status} ${sent.errorResult?.result().switch().name}`);
    }
    const final = await s.pollTransaction(sent.hash, { attempts: 60 });
    if (final.status !== rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`expected a failed transaction, got ${final.status} (${sent.hash})`);
    }
    const opResult = final.resultXdr.result().results()[0]?.tr().invokeHostFunctionResult();
    return {
      hash: sent.hash,
      ledger: final.ledger,
      result: final.resultXdr.result().switch().name,
      opResult: opResult?.switch().name,
      errors: chainErrors(final.diagnosticEventsXdr ?? []),
    };
  };

  const sourceOf = (from: Refusal["from"]) =>
    from === "account"
      ? account
      : from === "ambitPolicy"
        ? (config.policies.ambitPolicy as string)
        : (config.policies.spendingLimit as string);

  /**
   * Asserts the whole refusal: the pre-check's reason, the simulation's, and a transaction that
   * fails on the ledger with the same contract error, leaving `unchanged` as it was.
   */
  const refused = async (call: Call, r: Refusal) => {
    const expected = { source: sourceOf(r.from), code: r.code };
    if (r.check) {
      const answer = await check(r.check.amount, r.check.to, r.check.asset);
      expect(answer.ok ? "ok" : answer.reason, `${r.label}: pre-check`).toBe(r.check.reason);
    }

    const sim = await run(call);
    if (sim.ok) throw new Error(`${r.label}: the payment went through (${sim.hash})`);
    expect(sim.stage).toBe("simulate");
    expect(sim.errors, `${r.label}: simulation errors`).toContainEqual(expected);
    expect(adapter.refusalReason(account, sim.errors), `${r.label}: reason`).toEqual({
      reason: r.reason,
      errors: [expected],
    });

    const before = await r.unchanged();
    const forced = await force(call);
    note(`${r.label}: failed on ledger ${forced.ledger} with ${r.code} (${r.reason})`, forced.hash);
    expect(forced.result).toBe("txFailed");
    expect(forced.opResult).toBe("invokeHostFunctionTrapped");
    expect(forced.errors, `${r.label}: ledger errors`).toContainEqual(expected);
    expect(adapter.refusalReason(account, forced.errors), `${r.label}: ledger reason`).toEqual({
      reason: r.reason,
      errors: [expected],
    });
    expect(await r.unchanged(), `${r.label}: state`).toEqual(before);
    return forced;
  };

  /**
   * Runs `call`, which simulation must refuse, and returns the adapter's reading of the errors.
   * For refusals that cannot reach the ledger the way `refused` forces them: a token that fails
   * before the account is asked, or a signature that never verifies.
   */
  const simulatedRefusal = async (call: Call, label: string) => {
    const res = await run(call);
    if (res.ok) throw new Error(`${label}: the payment went through (${res.hash})`);
    expect(res.stage, `${label}: stage`).toBe("simulate");
    const refusal = adapter.refusalReason(account, res.errors);
    note(`${label}: refused in simulation (${refusal.reason}): ${explainRefusal(refusal)}`);
    return refusal;
  };

  return {
    config,
    adapter,
    owner,
    ownerSigner,
    agent,
    submitter,
    payee,
    payeeKey,
    stranger,
    strangerKey,
    account,
    token,
    otherToken,
    mandate,
    ruleRef,
    ruleId,
    asOwner,
    installHashes: installed.txHashes,
    note,
    report,
    mint,
    run,
    transfer,
    pay,
    view,
    balance,
    check,
    force,
    refused,
    simulatedRefusal,
  };
};

export type World = Awaited<ReturnType<typeof createWorld>>;
