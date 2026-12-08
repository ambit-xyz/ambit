import { readFileSync } from "node:fs";
import { UnsupportedAccount, UnsupportedAsset } from "@ambit/core";
import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { stellar, stellarAdapter } from "../src/adapter.js";
import { keypairSigner, stellarChain } from "../src/chain.js";
import { compile } from "../src/compile.js";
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
      period: { limit: 25n * UNIT, spent: 3n * UNIT, length: 720, lengthUnit: "ledger" },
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

  it("does not count a payment that has left the window, though the cached total still does", async () => {
    // 720 ledgers after the payment at 5914026, the spending limit's cached total still holds it.
    const later = replayServer({ ledger: 5914026 + 720 }).server;
    const m = await adapterWith(captureConfig(), later).readMandate(account, "1");
    expect(m?.period?.spent).toBe(0n);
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

describe("refusalReason", () => {
  const POLICY = capture.ambitPolicy;
  const LIMIT = capture.spendingLimit;
  const reason = (errors: { source: string; code: number }[]) =>
    adapterWith().refusalReason(errors);

  it.each([
    [account, 3000, "ruleNotFound"],
    [account, 3002, "ruleNotApplicable"],
    [account, 3016, "notSigner"],
    [LIMIT, 3221, "periodCapReached"],
    [LIMIT, 3223, "noSigner"],
    [POLICY, 9002, "wrongContract"],
    [POLICY, 9003, "functionNotAllowed"],
    [POLICY, 9004, "badArgs"],
    [POLICY, 9005, "fromNotAccount"],
    [POLICY, 9006, "payeeNotAllowed"],
    [POLICY, 9007, "amountNotPositive"],
    [POLICY, 9008, "amountAboveCap"],
    [POLICY, 9011, "noSigner"],
  ])("%s raising %i → %s", (source, code, expected) => {
    expect(reason([{ source, code }])).toBe(expected);
  });

  it("reads a code by the contract that raised it", () => {
    // 9006 from a contract that is not the network's ambit-policy, for example an old deployment.
    expect(reason([{ source: account, code: 9006 }])).toBe("unknown");
    expect(reason([{ source: POLICY, code: 3221 }])).toBe("unknown");
  });

  it("takes the first error it knows and maps the rest to unknown", () => {
    expect(
      reason([
        { source: "", code: 1 },
        { source: POLICY, code: 9006 },
        { source: LIMIT, code: 3221 },
      ]),
    ).toBe("payeeNotAllowed");
    expect(reason([{ source: LIMIT, code: 3224 }])).toBe("unknown");
    expect(reason([])).toBe("unknown");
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
