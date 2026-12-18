import { AccountRole, address, compileTransaction, isFullySignedTransaction } from "@solana/kit";
import { SYSVAR_INSTRUCTIONS_ADDRESS } from "@solana/sysvars";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { getTransferInstructionDataDecoder } from "../src/generated/index.js";
import {
  addAmbitSignature,
  buildTransfer,
  findPayment,
  sameMessage,
  signTransfer,
  simulateTransfer,
  submitTransfer,
  type TransferRequest,
  transactionFromWire,
  transactionToWire,
} from "../src/payment.js";
import { ruleAddress, tokenAccountAddress, vaultAddress } from "../src/utils/address.js";
import { newKey } from "./keys.js";
import { captured, pending, replayContext } from "./replay.js";

const BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const LAST_VALID = 500;

const agent = await newKey();
const ambit = await newKey();
const request: TransferRequest = {
  account: captured.accounts.account.address,
  ruleId: captured.ruleId,
  agent: agent.address,
  asset: captured.mint,
  to: captured.payee,
  amount: 1_500_000n,
};

type Status = { slot: bigint; err: unknown; confirmationStatus: string } | null;

type Chain = {
  /** What `getSignatureStatuses` answers on each call, in turn. The last one repeats. */
  statuses?: Status[];
  blockHeight?: number;
  simulation?: { err: unknown; logs?: string[]; unitsConsumed?: bigint };
};

const chain = ({ statuses = [null], blockHeight = 0, simulation = { err: null } }: Chain = {}) => {
  const sent: string[] = [];
  let lookups = 0;
  const context = { slot: 1n };
  const ctx = replayContext(
    { ambitSigner: ambit.address },
    {
      getLatestBlockhash: () =>
        pending({
          context,
          value: { blockhash: BLOCKHASH, lastValidBlockHeight: BigInt(LAST_VALID) },
        }),
      simulateTransaction: () => pending({ context, value: { logs: [], ...simulation } }),
      sendTransaction: (wire: string) => {
        sent.push(wire);
        return pending("");
      },
      getSignatureStatuses: () =>
        pending(() => {
          const status = statuses[Math.min(lookups, statuses.length - 1)] ?? null;
          lookups += 1;
          return { context, value: [status] };
        }),
      getBlockHeight: () => pending(BigInt(blockHeight)),
    },
  );
  return { ctx, sent, lookups: () => lookups };
};

const landed = (confirmationStatus: string, err: unknown = null): Status => ({
  slot: 42n,
  err,
  confirmationStatus,
});

describe("buildTransfer", () => {
  it("pays from the vault's token account to the payee's, signed by the agent and Ambit", async () => {
    const { ctx } = chain();
    const built = await buildTransfer(ctx, request);
    const account = address(request.account);
    const mint = address(request.asset);
    const vault = await vaultAddress(ctx.programAddress, account);
    const destination = await tokenAccountAddress(mint, address(request.to));

    expect(built).toMatchObject({
      agent: request.agent,
      ambitSigner: ambit.address,
      destination,
      lastValidBlockHeight: LAST_VALID,
    });
    expect(built.message.feePayer.address).toBe(request.agent);
    expect(built.message.lifetimeConstraint.blockhash).toBe(BLOCKHASH);

    const [instruction] = built.message.instructions;
    expect(instruction?.programAddress).toBe(ctx.programAddress);
    expect(instruction?.accounts?.map(({ address, role }) => [address, role])).toEqual([
      [agent.address, AccountRole.READONLY_SIGNER],
      [ambit.address, AccountRole.READONLY_SIGNER],
      [account, AccountRole.READONLY],
      [await ruleAddress(ctx.programAddress, account, request.ruleId), AccountRole.WRITABLE],
      [vault, AccountRole.READONLY],
      [mint, AccountRole.READONLY],
      [await tokenAccountAddress(mint, vault), AccountRole.WRITABLE],
      [destination, AccountRole.WRITABLE],
      [TOKEN_PROGRAM_ADDRESS, AccountRole.READONLY],
      [SYSVAR_INSTRUCTIONS_ADDRESS, AccountRole.READONLY],
    ]);
    const data = getTransferInstructionDataDecoder().decode(instruction?.data as Uint8Array);
    expect(data).toMatchObject({ amount: request.amount, assertion: { __option: "None" } });
  });

  it("leaves both signatures empty, the fee payer's first", async () => {
    const { signatures } = compileTransaction((await buildTransfer(chain().ctx, request)).message);
    expect(signatures).toEqual({ [agent.address]: null, [ambit.address]: null });
    expect(Object.keys(signatures)[0]).toBe(agent.address);
  });

  it("stops on a network whose config names no Ambit signer", async () => {
    const ctx = { ...chain().ctx, ambitSigner: null };
    await expect(buildTransfer(ctx, request)).rejects.toThrow("has no Ambit signer");
  });
});

describe("simulateTransfer", () => {
  it("reports what the payment would use", async () => {
    const { ctx } = chain({ simulation: { err: null, unitsConsumed: 12_684n } });
    const simulation = await simulateTransfer(ctx, await buildTransfer(ctx, request));
    expect(simulation).toEqual({ ok: true, unitsConsumed: 12_684 });
  });

  it("names the refusal", async () => {
    const { ctx } = chain({ simulation: { err: { InstructionError: [0, { Custom: 6006n }] } } });
    const simulation = await simulateTransfer(ctx, await buildTransfer(ctx, request));
    expect(simulation).toMatchObject({
      ok: false,
      refusal: { reason: "amountAboveCap", code: 6006 },
    });
  });
});

describe("signTransfer", () => {
  it("refuses a key that is not the agent's", async () => {
    const { ctx } = chain();
    const built = await buildTransfer(ctx, request);
    const other = await newKey();
    await expect(signTransfer(built, other.secretKey)).rejects.toThrow("not the agent's");
  });

  it("gives the agent's signature before anything is sent", async () => {
    const { ctx, sent } = chain();
    const signed = await signTransfer(await buildTransfer(ctx, request), agent.secretKey);
    expect(signed.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
    expect(signed.lastValidBlockHeight).toBe(LAST_VALID);
    expect(sent).toEqual([]);
  });
});

describe("a transfer the agent signed", () => {
  const built = async (overrides: Partial<TransferRequest> = {}) =>
    buildTransfer(chain().ctx, { ...request, ...overrides });
  const agentSigned = async () => (await signTransfer(await built(), agent.secretKey)).transaction;

  it("still lacks Ambit's signature", async () => {
    const transaction = await agentSigned();
    expect(transaction.signatures[agent.address]).not.toBeNull();
    expect(transaction.signatures[ambit.address]).toBeNull();
    expect(isFullySignedTransaction(transaction)).toBe(false);
  });

  it("goes over the wire unsigned and comes back signed with the same message", async () => {
    const transfer = await built();
    const received = transactionFromWire(transactionToWire(transfer));
    expect(Object.values(received.signatures)).toEqual([null, null]);
    expect(sameMessage(transfer, received)).toBe(true);

    const signed = transactionFromWire(transactionToWire(await agentSigned()));
    expect(sameMessage(transfer, signed)).toBe(true);
    expect(sameMessage(received, signed)).toBe(true);
  });

  it.each([
    ["amount", { amount: request.amount + 1n }],
    ["payee", { to: agent.address }],
    ["rule", { ruleId: request.ruleId + 1 }],
  ])("is not the same message with another %s", async (_, change) => {
    const signed = (await signTransfer(await built(change), agent.secretKey)).transaction;
    expect(sameMessage(await built(), signed)).toBe(false);
  });

  it("is complete once Ambit signs after the agent", async () => {
    const transaction = await agentSigned();
    const complete = await addAmbitSignature(transaction, ambit.secretKey);

    expect(isFullySignedTransaction(complete)).toBe(true);
    expect(complete.signatures[agent.address]).toEqual(transaction.signatures[agent.address]);
    expect(sameMessage(transaction, complete)).toBe(true);
  });

  it("is not signed by Ambit before the agent signed", async () => {
    const unsigned = compileTransaction((await built()).message);
    await expect(addAmbitSignature(unsigned, ambit.secretKey)).rejects.toThrow(
      `${agent.address} has not signed`,
    );
  });

  it("is not signed by Ambit when the agent's signature is of another message", async () => {
    const transaction = await agentSigned();
    const other = (await signTransfer(await built({ amount: 1n }), agent.secretKey)).transaction;
    const forged = {
      ...transaction,
      signatures: { ...transaction.signatures, [agent.address]: other.signatures[agent.address] },
    };
    await expect(addAmbitSignature(forged, ambit.secretKey)).rejects.toThrow("has not signed");
  });

  it("is not signed by a key the transaction does not name", async () => {
    const stranger = await newKey();
    await expect(addAmbitSignature(await agentSigned(), stranger.secretKey)).rejects.toThrow(
      "not a signer of the transaction",
    );
  });
});

describe("submitTransfer", () => {
  const signedOn = async (world: ReturnType<typeof chain>) => {
    const signed = await signTransfer(await buildTransfer(world.ctx, request), agent.secretKey);
    const transaction = await addAmbitSignature(signed.transaction, ambit.secretKey);
    return { ...signed, transaction };
  };

  it("sends once and waits until the payment is confirmed", async () => {
    const world = chain({ statuses: [null, landed("processed"), landed("confirmed")] });
    const signed = await signedOn(world);
    expect(await submitTransfer(world.ctx, signed)).toEqual({
      state: "confirmed",
      signature: signed.signature,
      slot: 42,
    });
    expect(world.sent).toHaveLength(1);
    expect(transactionFromWire(world.sent[0] as string).signatures).toEqual(
      signed.transaction.signatures,
    );
    expect(world.lookups()).toBe(3);
  });

  it("reports a payment the chain refused after it was sent", async () => {
    const refused = landed("confirmed", { InstructionError: [0, { Custom: 6007n }] });
    const world = chain({ statuses: [refused] });
    expect(await submitTransfer(world.ctx, await signedOn(world))).toMatchObject({
      state: "failed",
      refusal: { reason: "periodCapReached" },
    });
  });

  it("stops when the blockhash has expired and the payment never landed", async () => {
    const world = chain({ blockHeight: LAST_VALID + 1 });
    expect(await submitTransfer(world.ctx, await signedOn(world))).toMatchObject({
      state: "expired",
    });
    expect(world.sent).toHaveLength(1);
  });
});

describe("findPayment", () => {
  const SIGNATURE = "5".repeat(88);

  it("finds a landed payment by its signature alone", async () => {
    const { ctx } = chain({ statuses: [landed("finalized")] });
    expect(await findPayment(ctx, SIGNATURE)).toMatchObject({ state: "confirmed", slot: 42 });
  });

  it("keeps a payment pending while its blockhash can still land", async () => {
    const { ctx } = chain({ blockHeight: LAST_VALID });
    expect(await findPayment(ctx, SIGNATURE, LAST_VALID)).toEqual({
      state: "pending",
      signature: SIGNATURE,
    });
  });

  it("cannot call an unseen payment expired without its last valid block height", async () => {
    const { ctx } = chain({ blockHeight: LAST_VALID + 1 });
    expect(await findPayment(ctx, SIGNATURE)).toMatchObject({ state: "pending" });
    expect(await findPayment(ctx, SIGNATURE, LAST_VALID)).toMatchObject({ state: "expired" });
  });
});
