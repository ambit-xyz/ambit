import { type ChainAdapter, MandateInstallError, preCheck } from "@ambit-xyz/core";
import { mandateHash } from "@ambit-xyz/mandate";
import {
  Asset,
  Keypair,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { stellarAdapter } from "../src/adapter.js";
import { keypairSigner } from "../src/chain.js";
import { addr, createRpc, deployAccount, i128, invoke } from "../src/low-level/index.js";
import type { StellarNetworkConfig } from "../src/network.js";
import { fundWithFriendbot, loadNetwork, required } from "./testnet.js";

// The owner's whole flow through the adapter, on a fresh stock account: install a mandate signed
// and paid by the owner, let the agent pay, revoke it, and see the agent refused.
//
// The asset is a token the owner issues here, so no USDC is needed. The adapter gets a config
// whose asset list adds it.
const network = "stellar:testnet";
const config = loadNetwork(network);
const verifier = required(config.verifiers.ed25519, "verifiers.ed25519", network);
const server = new rpc.Server(required(config.rpcUrl, "rpcUrl", network));
const UNIT = 10_000_000n;

describe("owner flow on testnet", () => {
  const owner = Keypair.random();
  const agent = Keypair.random();
  const payeeKey = Keypair.random();
  const payee = payeeKey.publicKey();
  const signer = keypairSigner(owner.secret());
  let account = "";
  let token = "";
  let testConfig: StellarNetworkConfig = config;
  let mandate: Record<string, unknown> = {};

  // Every read waits for the RPC to have seen the last write.
  let lastWrite = 0;
  const adapter = (): ChainAdapter => {
    const reader = createRpc(testConfig, network);
    const minLedger = lastWrite;
    return stellarAdapter(network, testConfig, {
      ...reader,
      view: (c, f, a, o) => reader.view(c, f, a, { minLedger, ...o }),
      instance: (c, o) => reader.instance(c, { minLedger, ...o }),
    });
  };
  const wrote = async () => {
    lastWrite = (await server.getLatestLedger()).sequence;
  };

  const pay = (ruleRef: string, amount: bigint, to = payee) =>
    invoke({
      network,
      config,
      source: owner,
      contract: token,
      fn: "transfer",
      args: [addr(account), addr(to), i128(amount)],
      signer: { account, key: agent, verifier, ruleIds: [Number(ruleRef)] },
    });
  const balance = async (who: string) => {
    const res = await createRpc(config, network).view(token, "balance", [addr(who)], {
      minLedger: lastWrite,
    });
    if (!res.ok) throw new Error(res.error);
    return scValToNative(res.value) as bigint;
  };
  const submit = async (tx: ReturnType<TransactionBuilder["build"]>, key: Keypair) => {
    tx.sign(key);
    const sent = await server.sendTransaction(tx);
    const final = await server.pollTransaction(sent.hash, { attempts: 30 });
    if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(final.status);
  };
  const builder = async (key: Keypair) =>
    new TransactionBuilder(await server.getAccount(key.publicKey()), {
      fee: "100",
      networkPassphrase: config.networkPassphrase,
    }).setTimeout(120);

  beforeAll(async () => {
    await fundWithFriendbot(config, network, owner.publicKey());
    account = (
      await deployAccount({ network, config, source: owner, ownerPublicKey: owner.publicKey() })
    ).account;

    const asset = new Asset("AMBO", owner.publicKey());
    token = asset.contractId(config.networkPassphrase);
    testConfig = {
      ...config,
      assets: [...config.assets, { symbol: "AMBO", contract: token, decimals: 7 }],
    };
    const create = (await builder(owner)).addOperation(
      Operation.createStellarAssetContract({ asset }),
    );
    await submit(await server.prepareTransaction(create.build()), owner);
    const minted = await invoke({
      network,
      config,
      source: owner,
      contract: token,
      fn: "mint",
      args: [addr(account), i128(100n * UNIT)],
    });
    if (!minted.ok) throw new Error(`mint: ${minted.error}`);
    await fundWithFriendbot(config, network, payee);
    await submit(
      (await builder(payeeKey)).addOperation(Operation.changeTrust({ asset })).build(),
      payeeKey,
    );
    await wrote();

    const now = new Date();
    mandate = {
      version: "ambit-mandate/0",
      id: "owner-flow",
      network,
      account,
      agent: { label: "test-agent", signer: { type: "ed25519", publicKey: agent.publicKey() } },
      asset: { symbol: "AMBO", contract: token },
      limits: { maxPerPayment: "10", maxPerPeriod: "25", period: "1h" },
      payees: [payee],
      validUntil: new Date(now.getTime() + 86_400_000).toISOString().replace(/\.\d+Z$/, "Z"),
      description: "Owner flow test",
    };
  });

  let ruleRef = "";

  it("installs a mandate signed and paid by the owner", async () => {
    const a = adapter();
    const compiled = a.compile(mandate, await a.currentPosition());
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
    const result = await a.installMandate(compiled.compiled, signer);
    expect(result.txHashes).toHaveLength(2);
    ruleRef = result.ruleRef;
    await wrote();

    const listed = await adapter().listMandates(account);
    expect(listed.map((m) => [m.ruleRef, m.mandateHash, m.installState])).toEqual([
      [ruleRef, mandateHash(mandate as never), "complete"],
    ]);
  });

  it("refuses to install the same mandate twice", async () => {
    const a = adapter();
    const compiled = a.compile(mandate, await a.currentPosition());
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
    const err = await a.installMandate(compiled.compiled, signer).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MandateInstallError);
    expect((err as Error).message).toContain(`already on the chain as rule ${ruleRef}`);
  });

  /** The pre-check's answer for a payment, from the mandate as the adapter reads it now. */
  const check = async (amount: bigint, to = payee) => {
    const a = adapter();
    const onChain = await a.readMandate(account, ruleRef);
    const { position } = await a.currentPosition();
    return preCheck({
      mandate: onChain,
      payment: { network, asset: token, to, amount },
      position: position + 1,
      localHash: mandateHash(mandate as never),
    });
  };

  it("refuses what the pre-check refuses, for the same reason", async () => {
    for (const [amount, to, reason] of [
      [11n * UNIT, payee, "amountAboveCap"],
      // Not on the list, but able to hold the token (its issuer). An address with no trustline
      // fails in the token during simulation, before the account checks the payment.
      [1n * UNIT, owner.publicKey(), "payeeNotAllowed"],
    ] as const) {
      const answer = await check(amount, to);
      expect(answer.ok ? "ok" : answer.reason).toBe(reason);
      const refused = await pay(ruleRef, amount, to);
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(adapter().refusalReason(account, refused.errors).reason).toBe(reason);
    }
  });

  it("lets the agent pay within the mandate, as the pre-check says", async () => {
    const before = await check(3n * UNIT);
    expect(before).toMatchObject({
      ok: true,
      remaining: { perPayment: 10n * UNIT, period: 25n * UNIT, periodResetsAt: null },
    });
    const paid = await pay(ruleRef, 3n * UNIT);
    expect(paid.ok).toBe(true);
    lastWrite = paid.ok ? paid.ledger : lastWrite;
    expect(await balance(payee)).toBe(3n * UNIT);

    const after = await check(3n * UNIT);
    expect(after.remaining.period).toBe(22n * UNIT);
    expect(after.remaining.periodResetsAt).toBe((paid.ok ? paid.ledger : 0) + 720);
  });

  it("refuses to revoke the Default rule", async () => {
    await expect(adapter().revokeMandate(account, "0", signer)).rejects.toThrow("is not a mandate");
  });

  it("stops the agent once the owner revokes the mandate", async () => {
    const revoked = await adapter().revokeMandate(account, ruleRef, signer);
    expect(revoked.txHashes).toHaveLength(1);
    await wrote();

    expect(await adapter().listMandates(account)).toEqual([]);

    const refused = await pay(ruleRef, 1n * UNIT);
    expect(refused.ok).toBe(false);
    if (!refused.ok)
      expect(adapter().refusalReason(account, refused.errors).reason).toBe("ruleNotFound");
    expect(await balance(payee)).toBe(3n * UNIT);
  });
});
