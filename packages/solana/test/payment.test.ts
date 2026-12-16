import { AccountRole, address } from "@solana/kit";
import { SYSVAR_INSTRUCTIONS_ADDRESS } from "@solana/sysvars";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { getTransferInstructionDataDecoder } from "../src/generated/index.js";
import {
  buildTransfer,
  findPayment,
  signTransfer,
  simulateTransfer,
  submitTransfer,
  type TransferRequest,
} from "../src/payment.js";
import { ruleAddress, tokenAccountAddress, vaultAddress } from "../src/utils/address.js";
import { newKey } from "./keys.js";
import { captured, pending, replayContext } from "./replay.js";

const BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const LAST_VALID = 500;

const agent = await newKey();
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
  const ctx = replayContext({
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
  });
  return { ctx, sent, lookups: () => lookups };
};

const landed = (confirmationStatus: string, err: unknown = null): Status => ({
  slot: 42n,
  err,
  confirmationStatus,
});

describe("buildTransfer", () => {
  it("pays from the vault's token account to the payee's, with the agent as only signer", async () => {
    const { ctx } = chain();
    const built = await buildTransfer(ctx, request);
    const account = address(request.account);
    const mint = address(request.asset);
    const vault = await vaultAddress(ctx.programAddress, account);
    const destination = await tokenAccountAddress(mint, address(request.to));

    expect(built).toMatchObject({
      agent: request.agent,
      destination,
      lastValidBlockHeight: LAST_VALID,
    });
    expect(built.message.feePayer.address).toBe(request.agent);
    expect(built.message.lifetimeConstraint.blockhash).toBe(BLOCKHASH);

    const [instruction] = built.message.instructions;
    expect(instruction?.programAddress).toBe(ctx.programAddress);
    expect(instruction?.accounts?.map(({ address, role }) => [address, role])).toEqual([
      [agent.address, AccountRole.READONLY_SIGNER],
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

  it("gives the signature before anything is sent", async () => {
    const { ctx, sent } = chain();
    const signed = await signTransfer(await buildTransfer(ctx, request), agent.secretKey);
    expect(signed.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
    expect(signed.lastValidBlockHeight).toBe(LAST_VALID);
    expect(sent).toEqual([]);
  });
});

describe("submitTransfer", () => {
  const signedOn = async (world: ReturnType<typeof chain>) =>
    signTransfer(await buildTransfer(world.ctx, request), agent.secretKey);

  it("sends once and waits until the payment is confirmed", async () => {
    const world = chain({ statuses: [null, landed("processed"), landed("confirmed")] });
    const signed = await signedOn(world);
    expect(await submitTransfer(world.ctx, signed)).toEqual({
      state: "confirmed",
      signature: signed.signature,
      slot: 42,
    });
    expect(world.sent).toHaveLength(1);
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
