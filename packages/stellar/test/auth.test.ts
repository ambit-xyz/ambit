import type { OwnerSigner } from "@ambit-xyz/core";
import {
  Account,
  Address,
  Keypair,
  type rpc,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  type ContractCall,
  entryToSign,
  type InvokeServer,
  invoke,
} from "../src/low-level/auth.js";
import { u32 } from "../src/low-level/scval.js";
import { captureConfig } from "./replay.js";

const NETWORK = "stellar:testnet";
const config = captureConfig();
const ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 1));
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 2));
const VERIFIER = StrKey.encodeContract(Buffer.alloc(32, 3));
const CALL: ContractCall = { contract: ACCOUNT, fn: "remove_context_rule", args: [u32(4)] };

const invocation = (
  call: ContractCall,
  under: xdr.SorobanAuthorizedInvocation[] = [],
): xdr.SorobanAuthorizedInvocation =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(call.contract).toScAddress(),
        functionName: call.fn,
        args: call.args,
      }),
    ),
    subInvocations: under,
  });

/** An unsigned entry by `address`, as a recording simulation returns it. */
const entry = (
  address: string,
  root: xdr.SorobanAuthorizedInvocation = invocation(CALL),
): xdr.SorobanAuthorizationEntry =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(address).toScAddress(),
        nonce: xdr.Int64.fromString("7"),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: root,
  });

/** An entry the transaction signature approves. */
const sourceEntry = (root = invocation(CALL)) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: root,
  });

describe("entryToSign", () => {
  it("returns the account's one entry for exactly the call", () => {
    const mine = entry(ACCOUNT);
    expect(entryToSign([mine], ACCOUNT, CALL)).toBe(mine);
  });

  const creation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractHostFn(
      new xdr.CreateContractArgs({
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: Address.fromString(ACCOUNT).toScAddress(),
            salt: Buffer.alloc(32),
          }),
        ),
        executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32)),
      }),
    ),
    subInvocations: [],
  });

  it.each([
    ["no entry", [], "asks for 0 authorizations, 0 by"],
    ["an entry by another address", [entry(OTHER)], "asks for 1 authorizations, 0 by"],
    ["a second entry", [entry(ACCOUNT), entry(OTHER)], "asks for 2 authorizations, 1 by"],
    [
      "an entry the transaction signature would approve",
      [entry(ACCOUNT), sourceEntry()],
      "asks for 2 authorizations, 1 by",
    ],
    [
      "another function",
      [entry(ACCOUNT, invocation({ ...CALL, fn: "upgrade" }))],
      `to authorize ${ACCOUNT}.upgrade, not ${ACCOUNT}.remove_context_rule`,
    ],
    [
      "another contract",
      [entry(ACCOUNT, invocation({ ...CALL, contract: OTHER }))],
      `to authorize ${OTHER}.remove_context_rule, not`,
    ],
    [
      "other arguments",
      [entry(ACCOUNT, invocation({ ...CALL, args: [u32(0)] }))],
      "remove_context_rule with other arguments",
    ],
    ["fewer arguments", [entry(ACCOUNT, invocation({ ...CALL, args: [] }))], "other arguments"],
    [
      "a call under it",
      [
        entry(
          ACCOUNT,
          invocation(CALL, [invocation({ contract: OTHER, fn: "transfer", args: [] })]),
        ),
      ],
      "with 1 more calls under it",
    ],
    ["a contract creation", [entry(ACCOUNT, creation)], "to authorize a contract creation"],
  ])("refuses %s", (_, entries, message) => {
    const refusal = entryToSign(entries, ACCOUNT, CALL);
    expect(typeof refusal).toBe("string");
    expect(refusal).toContain(message);
  });
});

/** A key that records what it signs. */
const recording = (key = Keypair.random()) => {
  const signed: Uint8Array[] = [];
  const signer: OwnerSigner = {
    address: key.publicKey(),
    sign: async (message) => {
      signed.push(message);
      return new Uint8Array(key.sign(Buffer.from(message)));
    },
  };
  return { signer, signed };
};

const simulated = (auth: xdr.SorobanAuthorizationEntry[]) =>
  ({
    _parsed: true,
    id: "1",
    latestLedger: 100,
    events: [],
    transactionData: new SorobanDataBuilder(),
    minResourceFee: "5000",
    result: { auth, retval: xdr.ScVal.scvVoid() },
  }) as unknown as rpc.Api.SimulateTransactionResponse;

type Script = {
  recorded?: xdr.SorobanAuthorizationEntry[];
  simulate?: () => Promise<rpc.Api.SimulateTransactionResponse>;
  send?: () => Promise<rpc.Api.SendTransactionResponse>;
  poll?: () => Promise<rpc.Api.GetTransactionResponse>;
};

/** A server that answers from `script` and records what it was asked. */
const fakeServer = (script: Script = {}) => {
  const asked: string[] = [];
  const sent: Transaction[] = [];
  const server = {
    getAccount: async (id: string) => {
      asked.push("getAccount");
      return new Account(id, "1");
    },
    getLatestLedger: async () => {
      asked.push("getLatestLedger");
      return { id: "x", sequence: 100, protocolVersion: 23 };
    },
    simulateTransaction: async () => {
      asked.push("simulate");
      return script.simulate ? script.simulate() : simulated(script.recorded ?? [entry(ACCOUNT)]);
    },
    sendTransaction: async (tx: Transaction) => {
      asked.push("send");
      sent.push(tx);
      return script.send ? script.send() : { status: "PENDING", hash: "abc" };
    },
    pollTransaction: async () => {
      asked.push("poll");
      return script.poll
        ? script.poll()
        : { status: "SUCCESS", ledger: 101, returnValue: xdr.ScVal.scvU32(4) };
    },
  } as unknown as InvokeServer;
  return { server, asked, sent };
};

describe("invoke as the owner of a smart account", () => {
  const owner = recording();
  const call = (server: InvokeServer) =>
    invoke({
      network: NETWORK,
      config,
      server,
      source: owner.signer,
      ...CALL,
      signer: { account: ACCOUNT, key: owner.signer, verifier: VERIFIER, ruleIds: [0] },
    });

  it("signs the account's entry for exactly the call, then the transaction", async () => {
    owner.signed.length = 0;
    const { server, asked, sent } = fakeServer();
    expect(await call(server)).toEqual({ ok: true, hash: "abc", ledger: 101, returnValue: 4 });
    expect(asked).toEqual([
      "getAccount",
      "simulate",
      "getLatestLedger",
      "getAccount",
      "simulate",
      "send",
      "poll",
    ]);
    // The entry's digest, then the transaction hash.
    expect(owner.signed).toHaveLength(2);
    const [op] = sent[0]?.operations ?? [];
    const auth = (op as { auth?: xdr.SorobanAuthorizationEntry[] }).auth ?? [];
    expect(auth).toHaveLength(1);
    const creds = auth[0]?.credentials().address();
    expect(creds?.signatureExpirationLedger()).toBe(160);
    expect(creds?.signature().switch()).toEqual(xdr.ScValType.scvMap());
  });

  it("refuses an entry for another call before signing anything, and sends nothing", async () => {
    owner.signed.length = 0;
    const upgrade = entry(ACCOUNT, invocation({ contract: ACCOUNT, fn: "upgrade", args: [] }));
    const { server, asked } = fakeServer({ recorded: [upgrade] });
    const res = await call(server);
    expect(res).toMatchObject({
      ok: false,
      stage: "simulate",
      transient: false,
      maybeApplied: false,
    });
    expect(res.ok ? "" : res.error).toContain(`refused to sign: the simulation asks ${ACCOUNT}`);
    expect(owner.signed).toEqual([]);
    expect(asked).toEqual(["getAccount", "simulate"]);
  });

  it("refuses an extra entry the transaction signature would approve", async () => {
    owner.signed.length = 0;
    const { server, asked } = fakeServer({ recorded: [entry(ACCOUNT), sourceEntry()] });
    const res = await call(server);
    expect(res.ok ? "" : res.error).toContain("refused to sign");
    expect(owner.signed).toEqual([]);
    expect(asked).not.toContain("send");
  });

  it("knows that a failure before sending cannot have landed", async () => {
    const { server, asked } = fakeServer({
      simulate: () => Promise.reject(new Error("connect ECONNREFUSED")),
    });
    expect(await call(server)).toMatchObject({
      ok: false,
      stage: "simulate",
      error: "connect ECONNREFUSED",
      transient: true,
      maybeApplied: false,
    });
    expect(asked).not.toContain("send");
  });

  it("knows that a failure while sending or waiting may have landed", async () => {
    const lost = fakeServer({ send: () => Promise.reject(new Error("socket hang up")) });
    const lostRes = await call(lost.server);
    expect(lostRes).toMatchObject({ ok: false, stage: "submit", maybeApplied: true });
    expect(lostRes).not.toHaveProperty("hash");

    const waiting = fakeServer({ poll: () => Promise.reject(new Error("timeout")) });
    expect(await call(waiting.server)).toMatchObject({
      ok: false,
      stage: "submit",
      transient: true,
      maybeApplied: true,
      hash: "abc",
    });

    const notFound = fakeServer({
      poll: async () => ({ status: "NOT_FOUND" }) as rpc.Api.GetTransactionResponse,
    });
    expect(await call(notFound.server)).toMatchObject({ maybeApplied: true, hash: "abc" });
  });

  it("knows that a transaction the network refused or that failed did not land", async () => {
    const busy = fakeServer({
      send: async () =>
        ({ status: "TRY_AGAIN_LATER", hash: "abc" }) as rpc.Api.SendTransactionResponse,
    });
    expect(await call(busy.server)).toMatchObject({ transient: true, maybeApplied: false });

    const failed = fakeServer({
      poll: async () => ({ status: "FAILED" }) as rpc.Api.GetTransactionResponse,
    });
    expect(await call(failed.server)).toMatchObject({
      transient: false,
      maybeApplied: false,
      hash: "abc",
    });
  });
});
