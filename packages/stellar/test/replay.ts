// Test helpers: a fake RPC server that replays responses captured from testnet.
import { readFileSync } from "node:fs";
import {
  Address,
  type rpc,
  StrKey,
  scValToNative,
  type Transaction,
  xdr,
} from "@stellar/stellar-sdk";
import type { RpcServer } from "../src/low-level/rpc.js";
import type { StellarNetworkConfig } from "../src/network.js";
import { loadNetwork } from "./testnet.js";

type View = {
  contract: string;
  fn: string;
  args: (string | number)[];
  latestLedger: number;
  retval?: string;
  codes?: number[];
};

export type Capture = {
  account: string;
  owner: string;
  agent: string;
  payee: string;
  token: string;
  ed25519Verifier: string;
  ambitPolicy: string;
  spendingLimit: string;
  instance: { wasmHash: string; entryXdr: string };
  views: Record<string, View>;
};

export const capture = JSON.parse(
  readFileSync(
    new URL("../../../tests/fixtures/chain/testnet-reads.json", import.meta.url),
    "utf8",
  ),
) as Capture;

/** The rule the capture's mandates are on: a token the capture issued itself. */
export const captureAsset = () => ({ symbol: "AMBT", contract: capture.token, decimals: 7 });

/**
 * The testnet config with the addresses the capture was made with. Its asset list holds the
 * capture's token, which the real config does not list.
 */
export const captureConfig = (): StellarNetworkConfig => {
  const config = loadNetwork("stellar:testnet");
  return {
    ...config,
    assets: [...config.assets, captureAsset()],
    accountWasmHash: capture.instance.wasmHash,
    verifiers: { ...config.verifiers, ed25519: capture.ed25519Verifier },
    policies: { ambitPolicy: capture.ambitPolicy, spendingLimit: capture.spendingLimit },
  };
};

/**
 * A diagnostic event carrying one contract error, as a refused simulation reports it, raised by
 * `contract` (or by the host when absent).
 */
export const errorEvent = (code: number | xdr.ScError, contract?: string): xdr.DiagnosticEvent =>
  new xdr.DiagnosticEvent({
    inSuccessfulContractCall: false,
    event: new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: contract ? (StrKey.decodeContract(contract) as unknown as xdr.Hash) : null,
      type: xdr.ContractEventType.diagnostic(),
      body: new xdr.ContractEventBody(
        0,
        new xdr.ContractEventV0({
          topics: [
            xdr.ScVal.scvSymbol("error"),
            xdr.ScVal.scvError(typeof code === "number" ? xdr.ScError.sceContract(code) : code),
          ],
          data: xdr.ScVal.scvVoid(),
        }),
      ),
    }),
  });

const argKey = (args: unknown[]) =>
  JSON.stringify(args, (_, v) => (typeof v === "bigint" ? v.toString() : v));

/** The ledger the capture was read at, and a close time for it. */
export const CAPTURE_LEDGER = 5914030;
export const CAPTURE_CLOSE_TIME = 1764000000;

/**
 * A server that answers every captured call. Unknown calls fail the test. `ledger` makes every
 * answer report that ledger instead, as if the same state were read later.
 */
export const replayServer = (overrides: { instanceEntryXdr?: string; ledger?: number } = {}) => {
  const calls: { fn: string; args: unknown[] }[] = [];
  const at = (ledger: number) => Math.max(ledger, overrides.ledger ?? 0);
  const server: RpcServer = {
    getLatestLedger: async () =>
      ({
        sequence: at(CAPTURE_LEDGER),
        closeTime: String(CAPTURE_CLOSE_TIME),
      }) as rpc.Api.GetLatestLedgerResponse,
    simulateTransaction: async (tx) => {
      const op = (tx as Transaction).operations[0] as unknown as { func: xdr.HostFunction };
      const call = op.func.invokeContract();
      const contract = Address.fromScAddress(call.contractAddress()).toString();
      const fn = call.functionName().toString();
      const args = call.args().map((a) => scValToNative(a));
      calls.push({ fn, args });
      const view = Object.values(capture.views).find(
        (v) => v.contract === contract && v.fn === fn && argKey(v.args) === argKey(args),
      );
      if (!view) throw new Error(`no captured response for ${fn}(${argKey(args)})`);
      if (view.retval === undefined) {
        return {
          error: `HostError: Error(Contract, #${view.codes?.[0]})`,
          events: (view.codes ?? []).map((code) => errorEvent(code, view.contract)),
          latestLedger: at(view.latestLedger),
        } as unknown as rpc.Api.SimulateTransactionResponse;
      }
      return {
        result: { retval: xdr.ScVal.fromXDR(view.retval, "base64"), auth: [] },
        events: [],
        latestLedger: at(view.latestLedger),
      } as unknown as rpc.Api.SimulateTransactionResponse;
    },
    getLedgerEntries: async () =>
      ({
        entries: [
          {
            val: xdr.LedgerEntryData.fromXDR(
              overrides.instanceEntryXdr ?? capture.instance.entryXdr,
              "base64",
            ),
          },
        ],
        latestLedger: at(CAPTURE_LEDGER),
      }) as unknown as rpc.Api.GetLedgerEntriesResponse,
  };
  return { server, calls };
};
