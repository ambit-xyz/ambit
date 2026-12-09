import { type rpc, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  ChainReadError,
  chainErrors,
  contractErrorCodes,
  createRpc,
  type RpcServer,
} from "../src/low-level/rpc.js";
import { captureConfig, errorEvent } from "./replay.js";

const NETWORK = "stellar:testnet";
const ACCOUNT = "CAWPGCR6NZXBN6HZ6A437EUGKWMEBC576SQFL2I666NUZWK2RCG53X7V";

/** A server whose simulations report the given ledgers, one per call. */
const lagging = (
  ledgers: number[],
  result: object = { result: { retval: xdr.ScVal.scvU32(7) } },
) => {
  let calls = 0;
  const server = {
    simulateTransaction: async () => {
      const latestLedger = ledgers[Math.min(calls, ledgers.length - 1)];
      calls++;
      return { ...result, latestLedger } as unknown as rpc.Api.SimulateTransactionResponse;
    },
  } as unknown as RpcServer;
  return { server, calls: () => calls };
};

describe("createRpc", () => {
  it("reads the latest ledger with its close time", async () => {
    const server = {
      getLatestLedger: async () => ({ sequence: 42, closeTime: "1764000000" }),
    } as unknown as RpcServer;
    expect(await createRpc(captureConfig(), NETWORK, { server }).latestLedger()).toEqual({
      sequence: 42,
      closeTime: new Date("2025-11-24T16:00:00Z"),
    });
  });

  it("refuses a ledger without a close time", async () => {
    const server = { getLatestLedger: async () => ({ sequence: 42 }) } as unknown as RpcServer;
    await expect(createRpc(captureConfig(), NETWORK, { server }).latestLedger()).rejects.toThrow(
      ChainReadError,
    );
  });

  it("returns a view's value and the ledger it was read at", async () => {
    const { server } = lagging([10]);
    const res = await createRpc(captureConfig(), NETWORK, { server }).view(ACCOUNT, "f", []);
    expect(res).toMatchObject({ ok: true, ledger: 10 });
  });

  it("retries a read until the RPC has caught up with minLedger", async () => {
    const { server, calls } = lagging([10, 11, 12]);
    const rpcClient = createRpc(captureConfig(), NETWORK, { server, pollMs: 1 });
    const res = await rpcClient.view(ACCOUNT, "f", [], { minLedger: 12 });
    expect(res.ledger).toBe(12);
    expect(calls()).toBe(3);
  });

  it("gives up when the RPC never reaches minLedger", async () => {
    const { server } = lagging([10]);
    const rpcClient = createRpc(captureConfig(), NETWORK, { server, pollMs: 1, catchUpMs: 20 });
    await expect(rpcClient.view(ACCOUNT, "f", [], { minLedger: 12 })).rejects.toThrow(
      "RPC still at ledger 10, needed 12",
    );
  });

  it("returns a refusal with the contract codes from the diagnostic events", async () => {
    const refused = { error: "HostError", events: [errorEvent(9006), errorEvent(9006)] };
    const { server } = lagging([10], refused);
    expect(await createRpc(captureConfig(), NETWORK, { server }).view(ACCOUNT, "f", [])).toEqual({
      ok: false,
      error: "HostError",
      codes: [9006],
      ledger: 10,
    });
  });

  it("throws when a view returns nothing", async () => {
    const { server } = lagging([10], { result: {} });
    await expect(
      createRpc(captureConfig(), NETWORK, { server }).view(ACCOUNT, "f", []),
    ).rejects.toThrow("f returned nothing");
  });

  it("throws for a contract with no instance entry", async () => {
    const server = {
      getLedgerEntries: async () => ({ entries: [], latestLedger: 10 }),
    } as unknown as RpcServer;
    await expect(createRpc(captureConfig(), NETWORK, { server }).instance(ACCOUNT)).rejects.toThrow(
      "not found",
    );
  });

  it("needs an RPC URL from the config unless one is passed", () => {
    const config = { ...captureConfig(), rpcUrl: null };
    expect(() => createRpc(config, NETWORK)).toThrow("stellar:testnet.rpcUrl is not set");
    expect(() => createRpc(config, NETWORK, { rpcUrl: "https://rpc.example.com" })).not.toThrow();
  });
});

describe("contractErrorCodes", () => {
  it("keeps contract errors only, once each, in order", () => {
    const other = new xdr.DiagnosticEvent({
      inSuccessfulContractCall: false,
      event: new xdr.ContractEvent({
        ext: new xdr.ExtensionPoint(0),
        contractId: null,
        type: xdr.ContractEventType.diagnostic(),
        body: new xdr.ContractEventBody(
          0,
          new xdr.ContractEventV0({ topics: [xdr.ScVal.scvU32(1)], data: xdr.ScVal.scvVoid() }),
        ),
      }),
    });
    expect(
      contractErrorCodes([errorEvent(3002), other, errorEvent(9006), errorEvent(3002)]),
    ).toEqual([3002, 9006]);
  });
});

describe("chainErrors", () => {
  const POLICY = captureConfig().policies.ambitPolicy as string;

  it("keeps the contract that raised each error, once per contract and code", () => {
    const events = [
      errorEvent(9006, POLICY),
      errorEvent(9006, POLICY),
      errorEvent(3002, ACCOUNT),
      errorEvent(7),
    ];
    expect(chainErrors(events)).toEqual([
      { source: POLICY, code: 9006 },
      { source: ACCOUNT, code: 3002 },
      { source: "", code: 7 },
    ]);
  });

  it("keeps a host error with its type, apart from contract codes", () => {
    const crypto = xdr.ScError.sceCrypto(xdr.ScErrorCode.scecInvalidInput());
    const events = [errorEvent(crypto, ACCOUNT), errorEvent(2, ACCOUNT)];
    expect(chainErrors(events)).toEqual([
      { source: ACCOUNT, code: 2, host: "crypto" },
      { source: ACCOUNT, code: 2 },
    ]);
    expect(contractErrorCodes(events)).toEqual([2]);
  });
});
