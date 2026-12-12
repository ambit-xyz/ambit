import { readFileSync } from "node:fs";
import {
  type ChainError,
  MandateInstallError,
  type Period,
  periodWindow,
  UnsupportedAccount,
  UnsupportedAsset,
} from "@ambit-xyz/core";
import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { type SendAsOwner, stellar, stellarAdapter } from "../src/adapter.js";
import { keypairSigner, stellarChain } from "../src/chain.js";
import { type CompiledMandate, compile } from "../src/compile.js";
import type { InvokeResult } from "../src/low-level/auth.js";
import { ChainReadError, createRpc } from "../src/low-level/rpc.js";
import type { StellarNetworkConfig } from "../src/network.js";
import {
  CAPTURE_CLOSE_TIME,
  CAPTURE_LEDGER,
  capture,
  captureAsset,
  captureConfig,
  replayServer,
} from "./replay.js";

// Every response is a real testnet response (tests/fixtures/chain/testnet-reads.json): rules 0
// (Default), 1 (ambit-policy and spending limit, one payment of 3 units at ledger 5914026),
// 2 (removed) and 3 (ambit-policy only).
const UNIT = 10_000_000n;
const NETWORK = "stellar:testnet";
const { account } = capture;

const adapterWith = (
  config: StellarNetworkConfig = captureConfig(),
  server = replayServer().server,
) => stellarAdapter(NETWORK, config, createRpc(config, NETWORK, { server }));

/** The capture's instance entry with its `Count` set to another value. */
const withCount = (count: number) => {
  const entry = xdr.LedgerEntryData.fromXDR(capture.instance.entryXdr, "base64");
  const storage = entry.contractData().val().instance().storage() ?? [];
  const key = storage.find((e) => (scValToNative(e.key()) as string[])[0] === "Count");
  key?.val(xdr.ScVal.scvU32(count));
  return entry.toXDR("base64");
};

describe("readMandate", () => {
  it("reads a full mandate as plain data", async () => {
    expect(await adapterWith().readMandate(account, "1")).toEqual({
      chain: NETWORK,
      account,
      ruleRef: "1",
      name: "ambit:capture1",
      mandateHash: "07".repeat(32),
      agents: [capture.agent],
      payees: [capture.payee],
      asset: { symbol: "AMBT", contract: capture.token },
      decimals: 7,
      maxPerPayment: 10n * UNIT,
      period: {
        limit: 25n * UNIT,
        length: 720,
        lengthUnit: "ledger",
        history: [{ amount: 3n * UNIT, position: 5914026 }],
        maxPayments: 815,
        // 720 ledgers is what the mandate period 1h compiles to.
        mandatePeriod: "1h",
      },
      validUntil: {
        position: 5931303,
        unit: "ledger",
        approxTime: new Date(
          (CAPTURE_CLOSE_TIME + (5931303 - CAPTURE_LEDGER) * 5) * 1000,
        ).toISOString(),
      },
      installState: "complete",
    });
  });

  it("keeps a payment that has left the window, for the pre-check to leave out", async () => {
    // 720 ledgers after the payment at 5914026 the spending limit still holds it.
    const later = replayServer({ ledger: 5914026 + 720 }).server;
    const m = await adapterWith(captureConfig(), later).readMandate(account, "1");
    expect(m?.period?.history).toEqual([{ amount: 3n * UNIT, position: 5914026 }]);
    expect(periodWindow(m?.period as Period, 5914026 + 720)).toEqual({
      spent: 0n,
      payments: 0,
      resetsAt: null,
    });
  });

  it("reports a rule without the spending limit as incomplete", async () => {
    const m = await adapterWith().readMandate(account, "3");
    expect(m?.installState).toBe("incomplete");
    expect(m?.period).toBeNull();
  });

  it("returns null for a removed rule and for a rule that is not a mandate", async () => {
    expect(await adapterWith().readMandate(account, "2")).toBeNull();
    expect(await adapterWith().readMandate(account, "0")).toBeNull();
  });

  it("refuses a rule ID that is not a number", async () => {
    await expect(adapterWith().readMandate(account, "x")).rejects.toThrow(TypeError);
  });
});

describe("listMandates", () => {
  it("lists the mandates across the gap a removed rule leaves", async () => {
    const mandates = await adapterWith().listMandates(account);
    expect(mandates.map((m) => m.ruleRef)).toEqual(["1", "3"]);
  });

  it("reads every rule ID up to the last rule and none past it", async () => {
    // Three rules below ID 4, one ID removed: IDs 0 to 2 at once, then the one still missing.
    const { server, calls } = replayServer();
    await adapterWith(captureConfig(), server).listMandates(account);
    const ruleReads = calls.filter((c) => c.fn === "get_context_rule").map((c) => c.args[0]);
    expect(ruleReads).toEqual([0, 1, 2, 3]);
  });

  it("stops once it has seen as many rules as the account reports", async () => {
    const { server, calls } = replayServer({ instanceEntryXdr: withCount(2) });
    const mandates = await adapterWith(captureConfig(), server).listMandates(account);
    expect(mandates.map((m) => m.ruleRef)).toEqual(["1"]);
    const ruleReads = calls.filter((c) => c.fn === "get_context_rule").map((c) => c.args[0]);
    expect(ruleReads).toEqual([0, 1]);
  });

  it("refuses a listing that does not match the account's own count", async () => {
    const { server } = replayServer({ instanceEntryXdr: withCount(4) });
    await expect(adapterWith(captureConfig(), server).listMandates(account)).rejects.toThrow(
      ChainReadError,
    );
  });
});

describe("refusing what the adapter cannot vouch for", () => {
  const otherCode = { ...captureConfig(), accountWasmHash: "00".repeat(32) };
  const noAsset = { ...captureConfig(), assets: [] };

  it("throws UnsupportedAccount for an account running other code", async () => {
    await expect(adapterWith(otherCode).readMandate(account, "1")).rejects.toThrow(
      UnsupportedAccount,
    );
    await expect(adapterWith(otherCode).listMandates(account)).rejects.toThrow(UnsupportedAccount);
  });

  it("throws UnsupportedAsset for a mandate on an asset the network does not list", async () => {
    const err = await adapterWith(noAsset)
      .readMandate(account, "1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnsupportedAsset);
    expect(err).toMatchObject({ ruleRef: "1", contract: capture.token });
    await expect(adapterWith(noAsset).listMandates(account)).rejects.toThrow(UnsupportedAsset);
  });
});

describe("findMandate", () => {
  it("finds the rule that holds a mandate hash, and nothing for another hash", async () => {
    expect(await adapterWith().findMandate(account, "07".repeat(32))).toBe("1");
    expect(await adapterWith().findMandate(account, "08".repeat(32))).toBeNull();
  });

  it("finds a mandate on an asset the network does not list, which readMandate refuses", async () => {
    const noAsset = { ...captureConfig(), assets: [] };
    expect(await adapterWith(noAsset).findMandate(account, "07".repeat(32))).toBe("1");
  });
});

describe("refusalReason", () => {
  const POLICY = capture.ambitPolicy;
  const LIMIT = capture.spendingLimit;
  const ASSET = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
  const VERIFIER = "the-verifier";
  const config = {
    ...captureConfig(),
    assets: [{ symbol: "USDC", contract: ASSET, decimals: 7 }],
  };
  const refusal = (errors: ChainError[]) => adapterWith(config).refusalReason(account, errors);
  const reason = (errors: ChainError[]) => refusal(errors).reason;

  it.each([
    [account, 3000, "ruleNotFound"],
    [account, 3002, "ruleNotApplicable"],
    [account, 3014, "malformedAuth"],
    [account, 3016, "notSigner"],
    [LIMIT, 3221, "periodCapReached"],
    [LIMIT, 3223, "noSigner"],
    [LIMIT, 3224, "periodHistoryFull"],
    [POLICY, 9002, "wrongContract"],
    [POLICY, 9003, "functionNotAllowed"],
    [POLICY, 9004, "badArgs"],
    [POLICY, 9005, "fromNotAccount"],
    [POLICY, 9006, "payeeNotAllowed"],
    [POLICY, 9007, "amountNotPositive"],
    [POLICY, 9008, "amountAboveCap"],
    [POLICY, 9011, "noSigner"],
    [ASSET, 6, "payeeCannotReceive"],
    [ASSET, 10, "insufficientBalance"],
    [ASSET, 11, "assetFrozen"],
    [ASSET, 13, "payeeCannotReceive"],
  ])("%s raising %i → %s", (source, code, expected) => {
    expect(refusal([{ source, code }])).toEqual({ reason: expected, errors: [{ source, code }] });
  });

  it("names a signature that does not verify by the host's crypto error, from any contract", () => {
    const crypto = { source: VERIFIER, code: 2, host: "crypto" };
    expect(refusal([crypto, { source: account, code: 2, host: "crypto" }])).toEqual({
      reason: "badSignature",
      errors: [crypto],
    });
  });

  it("reads a code by the contract that raised it", () => {
    // 9006 from a contract that is not the network's ambit-policy, for example an old deployment.
    expect(reason([{ source: "C-OLD-POLICY", code: 9006 }])).toBe("unknown");
    expect(reason([{ source: POLICY, code: 3221 }])).toBe("unknown");
    // A token the network does not list may use any numbers, including the account's.
    expect(reason([{ source: "C-OTHER-TOKEN", code: 3000 }])).toBe("unknown");
    expect(reason([{ source: account, code: 10 }])).toBe("unknown");
  });

  it("takes the first error it knows, and keeps every error when it knows none", () => {
    expect(
      reason([
        { source: "", code: 1 },
        { source: account, code: 6, host: "auth" },
        { source: POLICY, code: 9006 },
        { source: LIMIT, code: 3221 },
      ]),
    ).toBe("payeeNotAllowed");
    const raw = [
      { source: LIMIT, code: 3227 },
      { source: ASSET, code: 6, host: "auth" },
    ];
    expect(refusal(raw)).toEqual({ reason: "unknown", errors: raw });
    expect(refusal([])).toEqual({ reason: "unknown", errors: [] });
  });
});

describe("factory and compile", () => {
  it("refuses a network that is not Stellar", () => {
    expect(() => stellar({ network: "eip155:1", config: captureConfig() })).toThrow(
      "not a Stellar network",
    );
  });

  it("compiles with the network's addresses and asset list", () => {
    const mandate = JSON.parse(
      readFileSync(
        new URL("../../../tests/fixtures/mandates/valid/basic.json", import.meta.url),
        "utf8",
      ),
    ) as unknown;
    const config = captureConfig();
    const now = new Date("2026-11-20T00:00:00Z");
    const adapter = stellar({ network: NETWORK, config });
    expect(adapter.chain).toBe(NETWORK);
    expect(adapter.compile(mandate, { position: 1_000_000, time: now })).toEqual(
      compile(mandate, {
        network: NETWORK,
        now,
        currentLedger: 1_000_000,
        assets: config.assets,
        ed25519Verifier: config.verifiers.ed25519 as string,
        ambitPolicy: config.policies.ambitPolicy as string,
        spendingLimit: config.policies.spendingLimit as string,
      }),
    );
    expect(captureAsset().contract).toBe(capture.token);
  });
});

describe("currentPosition", () => {
  it("is the latest ledger and its close time", async () => {
    expect(await adapterWith().currentPosition()).toEqual({
      position: CAPTURE_LEDGER,
      time: new Date(CAPTURE_CLOSE_TIME * 1000),
    });
  });
});

describe("stellarChain", () => {
  it("serves the stellar namespace and builds an adapter from a config entry", () => {
    const entry = JSON.parse(
      readFileSync(new URL("../../../config/networks.json", import.meta.url), "utf8"),
    )["stellar:testnet"] as Record<string, unknown>;
    expect(stellarChain.namespace).toBe("stellar");
    expect(stellarChain.createAdapter({ network: NETWORK, entry }).chain).toBe(NETWORK);
  });

  it("signs for the owner with a Stellar secret, asynchronously", async () => {
    const key = Keypair.random();
    const signer = stellarChain.signerFromSecret(key.secret());
    expect(signer.address).toBe(key.publicKey());
    const message = new Uint8Array(32).fill(7);
    const signature = await signer.sign(message);
    expect(key.verify(Buffer.from(message), Buffer.from(signature))).toBe(true);
    expect(keypairSigner(key.secret()).address).toBe(key.publicKey());
  });
});

describe("installMandate and revokeMandate", () => {
  const owner = keypairSigner(Keypair.random().secret());
  const OTHER = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
  const mandate = {
    ...(JSON.parse(
      readFileSync(
        new URL("../../../tests/fixtures/mandates/valid/basic.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, unknown>),
    account,
    asset: { symbol: "AMBT", contract: capture.token },
  };
  const compiled = () => {
    const out = adapterWith().compile(mandate, {
      position: CAPTURE_LEDGER,
      time: new Date("2026-11-20T00:00:00Z"),
    });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    return out.compiled as CompiledMandate;
  };
  const done = (returnValue: unknown = null, hash = "h"): InvokeResult => ({
    ok: true,
    hash,
    ledger: CAPTURE_LEDGER,
    returnValue,
  });
  const refused: InvokeResult = {
    ok: false,
    stage: "simulate",
    error: "refused",
    codes: [],
    errors: [],
    transient: false,
    maybeApplied: false,
  };

  /** An adapter over the replay server whose writes go to `answer` instead of the network. */
  const writer = (answer: (fn: string, args: xdr.ScVal[]) => InvokeResult) => {
    const calls: { fn: string; args: xdr.ScVal[] }[] = [];
    const send: SendAsOwner = async (signer, to, fn, args) => {
      expect(signer).toBe(owner);
      expect(to).toBe(account);
      calls.push({ fn, args });
      return answer(fn, args);
    };
    const config = captureConfig();
    const rpc = createRpc(config, NETWORK, { server: replayServer().server });
    const adapter = stellarAdapter(NETWORK, config, rpc, {
      send,
      retryDelayMs: 0,
      wait: async () => {},
    });
    return { adapter, calls };
  };

  it("adds the rule, then its spending limit, with the compiled values", async () => {
    const c = compiled();
    const { adapter, calls } = writer((fn) =>
      fn === "add_context_rule" ? done({ id: 4 }, "h1") : done(null, "h2"),
    );
    expect(await adapter.installMandate(c, owner)).toEqual({
      ruleRef: "4",
      txHashes: ["h1", "h2"],
    });
    expect(calls.map((x) => x.fn)).toEqual(["add_context_rule", "add_policy"]);

    const [contextType, name, validUntil, signers, policies] = (calls[0]?.args ?? []).map((a) =>
      scValToNative(a),
    );
    expect(contextType).toEqual(["CallContract", capture.token]);
    expect(name).toBe(c.rule.name);
    expect(validUntil).toBe(c.rule.validUntil);
    expect(signers).toEqual([
      ["External", capture.ed25519Verifier, Buffer.from(c.rule.signers[0]?.publicKey ?? [])],
    ]);
    expect(Object.keys(policies as object)).toEqual([capture.ambitPolicy]);

    const [ruleId, limit, params] = (calls[1]?.args ?? []).map((a) => scValToNative(a));
    expect(ruleId).toBe(4);
    expect(limit).toBe(capture.spendingLimit);
    expect(params).toEqual({
      spending_limit: c.spendingLimitParams.spendingLimit,
      period_ledgers: c.spendingLimitParams.periodLedgers,
    });
  });

  it("removes the rule again when the spending limit is refused", async () => {
    const { adapter, calls } = writer((fn) =>
      fn === "add_policy" ? refused : done(fn === "add_context_rule" ? { id: 4 } : null),
    );
    const err = await adapter.installMandate(compiled(), owner).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MandateInstallError);
    expect(err).toMatchObject({ ruleRef: "4", rolledBack: true });
    expect(calls.map((x) => x.fn)).toEqual([
      "add_context_rule",
      "add_policy",
      "remove_context_rule",
    ]);
    expect(scValToNative(calls[2]?.args[0] as xdr.ScVal)).toBe(4);
  });

  it("refuses something that is not a compiled Stellar mandate", async () => {
    const { adapter, calls } = writer(() => done());
    await expect(adapter.installMandate({ rule: 1 }, owner)).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });

  it.each([
    [
      "another network",
      (c: CompiledMandate) => ({ ...c, network: "stellar:pubnet" }),
      "is for stellar:pubnet, not stellar:testnet",
    ],
    [
      "another ambit-policy",
      (c: CompiledMandate) => ({ ...c, rule: { ...c.rule, policies: [OTHER] } }),
      "names another ambit-policy",
    ],
    [
      "another spending limit",
      (c: CompiledMandate) => ({ ...c, spendingLimitPolicy: OTHER }),
      "names another spending limit",
    ],
    [
      "another verifier",
      (c: CompiledMandate) => ({
        ...c,
        rule: { ...c.rule, signers: c.rule.signers.map((x) => ({ ...x, verifier: OTHER })) },
      }),
      "names another ed25519 verifier",
    ],
    [
      "an unlisted asset",
      (c: CompiledMandate) => ({
        ...c,
        rule: { ...c.rule, contextType: { type: "CallContract" as const, contract: OTHER } },
      }),
      "an asset this network does not list",
    ],
  ])("refuses a mandate compiled for %s before signing anything", async (_, change, message) => {
    const { adapter, calls } = writer(() => done());
    await expect(adapter.installMandate(change(compiled()), owner)).rejects.toThrow(message);
    expect(calls).toEqual([]);
  });

  it("installs a mandate whose period was changed after compiling", async () => {
    const c = compiled();
    const { adapter } = writer((fn) => (fn === "add_context_rule" ? done({ id: 4 }) : done()));
    const changed = { ...c, spendingLimitParams: { ...c.spendingLimitParams, periodLedgers: 60 } };
    expect((await adapter.installMandate(changed, owner)).ruleRef).toBe("4");
  });

  it("revokes a mandate rule", async () => {
    const { adapter, calls } = writer(() => done(null, "h9"));
    // The replay still shows rule 1 after the removal, so the check before a retry never sees it
    // gone; the first send succeeds, so no retry runs.
    expect(await adapter.revokeMandate(account, "1", owner)).toEqual({ txHashes: ["h9"] });
    expect(calls.map((x) => [x.fn, scValToNative(x.args[0] as xdr.ScVal)])).toEqual([
      ["remove_context_rule", 1],
    ]);
  });

  it("never removes the Default rule, a rule that is not a mandate, or a missing rule", async () => {
    const { adapter, calls } = writer(() => done());
    await expect(adapter.revokeMandate(account, "0", owner)).rejects.toThrow("is not a mandate");
    await expect(adapter.revokeMandate(account, "2", owner)).rejects.toThrow("is not on");
    await expect(adapter.revokeMandate(account, "x", owner)).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });

  it("reports a refused removal", async () => {
    const { adapter } = writer(() => refused);
    await expect(adapter.revokeMandate(account, "1", owner)).rejects.toThrow(
      "remove_context_rule failed: refused",
    );
  });
});
