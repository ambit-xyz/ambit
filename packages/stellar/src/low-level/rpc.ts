import { type ChainError, type ChainId, required } from "@ambit-xyz/core";
import {
  Account,
  BASE_FEE,
  Contract,
  Operation,
  rpc,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarNetworkConfig } from "../network.js";
import { toHex } from "./scval.js";

export type Ledger = { sequence: number; closeTime: Date };

export type ReadOptions = {
  /**
   * Retry until the RPC has seen at least this ledger. A public RPC is load-balanced, so a read
   * right after a write can reach a node that has not ingested that write yet.
   */
  minLedger?: number;
};

export type ViewResult =
  | { ok: true; value: xdr.ScVal; ledger: number }
  | { ok: false; error: string; codes: number[]; ledger: number };

export type ContractInstance = {
  wasmHash: string;
  storage: xdr.ScMapEntry[];
  ledger: number;
};

/** What the readers need from the chain. `createRpc` is the real one; tests pass their own. */
export interface Rpc {
  readonly config: StellarNetworkConfig;
  readonly network: ChainId;
  latestLedger(): Promise<Ledger>;
  /** A read-only contract call, by simulation. Nothing is signed or submitted. */
  view(contract: string, fn: string, args: xdr.ScVal[], opts?: ReadOptions): Promise<ViewResult>;
  /** The contract's instance entry: its WASM hash and instance storage. */
  instance(contract: string, opts?: ReadOptions): Promise<ContractInstance>;
}

export type RpcServer = Pick<
  rpc.Server,
  "getLatestLedger" | "simulateTransaction" | "getLedgerEntries"
>;

export type RpcOptions = {
  /** Overrides `config.rpcUrl`, for example a private RPC provider. */
  rpcUrl?: string;
  server?: RpcServer;
  /** How long to wait for `minLedger` before giving up. Default 30 s. */
  catchUpMs?: number;
  pollMs?: number;
};

/**
 * The RPC server for a network: `rpcUrl` if given, otherwise the config's. Over HTTPS only. One
 * per adapter, shared by its reads and writes.
 */
export const rpcServer = (
  config: StellarNetworkConfig,
  network: ChainId,
  rpcUrl?: string,
): rpc.Server => new rpc.Server(rpcUrl ?? required(config.rpcUrl, "rpcUrl", network));

export class ChainReadError extends Error {
  constructor(
    message: string,
    readonly codes: number[] = [],
  ) {
    super(message);
    this.name = "ChainReadError";
  }
}

/**
 * Contract error codes in simulation diagnostic events, in the order they appear. A refused call
 * only says `Error(Auth, InvalidAction)` in its error string; the policy's own code is here.
 */
export const contractErrorCodes = (events: xdr.DiagnosticEvent[]): number[] => [
  ...new Set(chainErrors(events).flatMap((e) => (e.host ? [] : [e.code]))),
];

/**
 * Errors in diagnostic events with the contract that raised each, in the order they appear, once
 * each. An event without a contract ID comes from the host: its source is "". A contract's own
 * error keeps its code; an error the host raised, such as a failed signature check, also gets its
 * type as `host` (`crypto`, `budget`, `auth`…) and the host's code.
 */
export const chainErrors = (events: xdr.DiagnosticEvent[]): ChainError[] => {
  const errors: ChainError[] = [];
  for (const d of events) {
    const event = d.event();
    const id = event.contractId();
    const source = id ? StrKey.encodeContract(id as unknown as Buffer) : "";
    const body = event.body().v0();
    for (const v of [...body.topics(), body.data()]) {
      if (v.switch() !== xdr.ScValType.scvError()) continue;
      const err = v.error();
      const error: ChainError =
        err.switch() === xdr.ScErrorType.sceContract()
          ? { source, code: err.contractCode() }
          : { source, code: err.code().value, host: hostType(err.switch()) };
      if (
        !errors.some((e) => e.source === source && e.code === error.code && e.host === error.host)
      )
        errors.push(error);
    }
  }
  return errors;
};

/** `sceCrypto` → `crypto`. */
const hostType = (type: xdr.ScErrorType): string => type.name.replace(/^sce/, "").toLowerCase();

// Simulation does not check the source account, so the all-zero key with sequence 0 is enough.
const PLACEHOLDER_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const createRpc = (
  config: StellarNetworkConfig,
  network: ChainId,
  opts: RpcOptions = {},
): Rpc => {
  const server = opts.server ?? rpcServer(config, network, opts.rpcUrl);
  const catchUpMs = opts.catchUpMs ?? 30_000;
  const pollMs = opts.pollMs ?? 1_000;

  const caughtUp = async <T>(
    read: () => Promise<T>,
    ledgerOf: (result: T) => number,
    minLedger: number | undefined,
  ): Promise<T> => {
    const deadline = Date.now() + catchUpMs;
    for (;;) {
      const result = await read();
      if (minLedger === undefined || ledgerOf(result) >= minLedger) return result;
      if (Date.now() >= deadline) {
        throw new ChainReadError(`RPC still at ledger ${ledgerOf(result)}, needed ${minLedger}`);
      }
      await sleep(pollMs);
    }
  };

  return {
    config,
    network,

    async latestLedger() {
      const latest = await server.getLatestLedger();
      const seconds = Number(latest.closeTime);
      if (!Number.isFinite(seconds)) throw new ChainReadError("RPC returned no ledger close time");
      return { sequence: latest.sequence, closeTime: new Date(seconds * 1000) };
    },

    async view(contract, fn, args, readOpts = {}) {
      const tx = new TransactionBuilder(new Account(PLACEHOLDER_SOURCE, "0"), {
        fee: BASE_FEE,
        networkPassphrase: config.networkPassphrase,
      })
        .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
        .setTimeout(30)
        .build();
      const sim = await caughtUp(
        () => server.simulateTransaction(tx),
        (s) => s.latestLedger,
        readOpts.minLedger,
      );
      if (rpc.Api.isSimulationError(sim)) {
        const codes = contractErrorCodes(sim.events ?? []);
        return { ok: false, error: sim.error, codes, ledger: sim.latestLedger };
      }
      const value = sim.result?.retval;
      if (!value) throw new ChainReadError(`${fn} returned nothing`);
      return { ok: true, value, ledger: sim.latestLedger };
    },

    async instance(contract, readOpts = {}) {
      const res = await caughtUp(
        () => server.getLedgerEntries(new Contract(contract).getFootprint()),
        (r) => r.latestLedger,
        readOpts.minLedger,
      );
      const entry = res.entries[0];
      if (!entry) throw new ChainReadError(`contract ${contract} not found`);
      const instance = entry.val.contractData().val().instance();
      const executable = instance.executable();
      if (executable.switch() !== xdr.ContractExecutableType.contractExecutableWasm()) {
        throw new ChainReadError(`contract ${contract} is not a WASM contract`);
      }
      return {
        wasmHash: toHex(executable.wasmHash()),
        storage: instance.storage() ?? [],
        ledger: res.latestLedger,
      };
    },
  };
};
