import { type ChainAdapter, UnsupportedAccount, UnsupportedAsset } from "@ambit-xyz/core";
import { Asset, Keypair, Operation, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { stellarAdapter } from "../src/adapter.js";
import {
  type AccountSigner,
  addr,
  ambitParams,
  createRpc,
  deployAccount,
  i128,
  invoke,
  spendingLimitParams,
  sym,
  u32,
} from "../src/low-level/index.js";
import type { StellarNetworkConfig } from "../src/network.js";
import { fundWithFriendbot, loadNetwork, required } from "./testnet.js";

// The Stellar adapter reading what the owner installed on a fresh stock account: one mandate,
// then the same mandate without its spending limit, then removed.
//
// The asset is a token this test issues, so no USDC is needed. The real config does not list it,
// so the adapter here gets a config whose asset list adds it.
const network = "stellar:testnet";
const config = loadNetwork(network);
const policy = required(config.policies.ambitPolicy, "policies.ambitPolicy", network);
const spendingLimit = required(config.policies.spendingLimit, "policies.spendingLimit", network);
const verifier = required(config.verifiers.ed25519, "verifiers.ed25519", network);
const server = new rpc.Server(required(config.rpcUrl, "rpcUrl", network));

const UNIT = 10_000_000n;
const CAP = 10n * UNIT;
const PERIOD_CAP = 25n * UNIT;
const PERIOD = 720;
const HASH = "07".repeat(32);

describe("Stellar adapter on testnet", () => {
  const source = Keypair.random();
  const owner = Keypair.random();
  const agent = Keypair.random();
  const payeeKey = Keypair.random();
  const payee = payeeKey.publicKey();
  let account = "";
  let token = "";
  let ruleId = -1;
  let limitId = -1;
  let validUntil = 0;
  let testConfig: StellarNetworkConfig = config;

  // Every read after a write waits for the RPC to have seen the write.
  let lastWrite = 0;
  const adapter = (cfg: StellarNetworkConfig = testConfig): ChainAdapter => {
    const reader = createRpc(cfg, network);
    const minLedger = lastWrite;
    return stellarAdapter(network, cfg, {
      ...reader,
      view: (c, f, a, o) => reader.view(c, f, a, { minLedger, ...o }),
      instance: (c, o) => reader.instance(c, { minLedger, ...o }),
    });
  };

  const run = async (contract: string, fn: string, args: xdr.ScVal[], signer?: AccountSigner) => {
    const res = await invoke({
      network,
      config,
      source,
      contract,
      fn,
      args,
      ...(signer ? { signer } : {}),
    });
    if (!res.ok) throw new Error(`${fn}: ${res.error}`);
    lastWrite = res.ledger;
    return res;
  };
  const asOwner = (): AccountSigner => ({ account, key: owner, verifier, ruleIds: [0] });
  const send = async (tx: ReturnType<TransactionBuilder["build"]>, key: Keypair) => {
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
    await fundWithFriendbot(config, network, source.publicKey());
    const deployed = await deployAccount({
      network,
      config,
      source,
      ownerPublicKey: owner.publicKey(),
    });
    account = deployed.account;

    const asset = new Asset("AMBD", source.publicKey());
    token = asset.contractId(config.networkPassphrase);
    testConfig = {
      ...config,
      assets: [...config.assets, { symbol: "AMBD", contract: token, decimals: 7 }],
    };
    const create = (await builder(source)).addOperation(
      Operation.createStellarAssetContract({ asset }),
    );
    await send(await server.prepareTransaction(create.build()), source);
    await run(token, "mint", [addr(account), i128(100n * UNIT)]);
    await fundWithFriendbot(config, network, payee);
    await send(
      (await builder(payeeKey)).addOperation(Operation.changeTrust({ asset })).build(),
      payeeKey,
    );

    // The two install calls, in the order the owner makes them.
    validUntil = (await server.getLatestLedger()).sequence + 2 * PERIOD;
    const added = await run(
      account,
      "add_context_rule",
      [
        xdr.ScVal.scvVec([sym("CallContract"), addr(token)]),
        xdr.ScVal.scvString("ambit:adapter"),
        u32(validUntil),
        xdr.ScVal.scvVec([
          xdr.ScVal.scvVec([
            sym("External"),
            addr(verifier),
            xdr.ScVal.scvBytes(agent.rawPublicKey()),
          ]),
        ]),
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: addr(policy),
            val: ambitParams({
              mandateHash: Buffer.from(HASH, "hex"),
              maxPerPayment: CAP,
              payees: [payee],
            }),
          }),
        ]),
      ],
      asOwner(),
    );
    ruleId = (added.returnValue as { id: number }).id;
    const limited = await run(
      account,
      "add_policy",
      [u32(ruleId), addr(spendingLimit), spendingLimitParams(PERIOD_CAP, PERIOD)],
      asOwner(),
    );
    limitId = limited.returnValue as number;
    const signer = { account, key: agent, verifier, ruleIds: [ruleId] };
    await run(token, "transfer", [addr(account), addr(payee), i128(3n * UNIT)], signer);
  });

  it("lists exactly the installed mandate, with its values", async () => {
    expect(await adapter().listMandates(account)).toEqual([
      {
        chain: network,
        account,
        ruleRef: String(ruleId),
        name: "ambit:adapter",
        mandateHash: HASH,
        agents: [agent.publicKey()],
        payees: [payee],
        asset: { symbol: "AMBD", contract: token },
        decimals: 7,
        maxPerPayment: CAP,
        period: {
          limit: PERIOD_CAP,
          length: PERIOD,
          lengthUnit: "ledger",
          history: [{ amount: 3n * UNIT, position: expect.any(Number) }],
          maxPayments: 815,
          // 720 ledgers is what the mandate period 1h compiles to.
          mandatePeriod: "1h",
        },
        validUntil: { position: validUntil, unit: "ledger", approxTime: expect.any(String) },
        installState: "complete",
      },
    ]);
  });

  it("refuses an account that does not run the stock build", async () => {
    await expect(adapter().listMandates(policy)).rejects.toThrow(UnsupportedAccount);
  });

  it("refuses a mandate on an asset the network does not list", async () => {
    await expect(adapter(config).readMandate(account, String(ruleId))).rejects.toThrow(
      UnsupportedAsset,
    );
  });

  it("reports the mandate as incomplete once the spending limit is removed", async () => {
    await run(account, "remove_policy", [u32(ruleId), u32(limitId)], asOwner());
    const m = await adapter().readMandate(account, String(ruleId));
    expect(m?.installState).toBe("incomplete");
    expect(m?.period).toBeNull();
  });

  it("returns null once the rule is removed", async () => {
    await run(account, "remove_context_rule", [u32(ruleId)], asOwner());
    expect(await adapter().readMandate(account, String(ruleId))).toBeNull();
    expect(await adapter().listMandates(account)).toEqual([]);
  });
});
