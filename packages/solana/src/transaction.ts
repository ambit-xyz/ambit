import {
  type Address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Instruction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Transaction,
  signature as toSignature,
} from "@solana/kit";
import { type ClientContext, COMMITMENT, type SolanaRpc } from "./context.js";
import { type Refusal, refusalOf } from "./refusal.js";

export const buildMessage = async (
  rpc: SolanaRpc,
  feePayer: Address,
  instructions: readonly Instruction[],
) => {
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: COMMITMENT }).send();
  return pipe(
    createTransactionMessage({ version: "legacy" }),
    (message) => setTransactionMessageFeePayer(feePayer, message),
    (message) => setTransactionMessageLifetimeUsingBlockhash(lifetime, message),
    (message) => appendTransactionMessageInstructions(instructions, message),
  );
};

export type Message = Awaited<ReturnType<typeof buildMessage>>;

export const lastValidBlockHeightOf = (message: Message): number =>
  Number(message.lifetimeConstraint.lastValidBlockHeight);

export type Simulation = { ok: true; unitsConsumed: number } | { ok: false; refusal: Refusal };

/**
 * Where a sent transaction is. `failed` landed and was refused by the chain, with the fee paid.
 * `expired` never landed and can no longer land, so nothing changed.
 */
export type TransactionStatus =
  | { state: "confirmed"; signature: string; slot: number }
  | { state: "failed"; signature: string; slot: number; refusal: Refusal }
  | { state: "pending"; signature: string }
  | { state: "expired"; signature: string };

export class TransactionRefused extends Error {
  constructor(
    readonly refusal: Refusal,
    /** Set when the transaction landed and failed, null when it was refused before sending. */
    readonly signature: string | null,
  ) {
    super(refusal.message);
    this.name = "TransactionRefused";
  }
}

/** Runs the message on the RPC node without sending it. Signatures are not checked. */
export const simulate = async (rpc: SolanaRpc, message: Message): Promise<Simulation> => {
  const wire = getBase64EncodedWireTransaction(compileTransaction(message));
  const { value } = await rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, commitment: COMMITMENT })
    .send();
  if (value.err !== null) return { ok: false, refusal: refusalOf(value.err, value.logs ?? []) };
  return { ok: true, unitsConsumed: Number(value.unitsConsumed ?? 0) };
};

/**
 * Looks a transaction up by its signature. Without `lastValidBlockHeight` a transaction that
 * never landed stays `pending`, since nothing tells when it can no longer land.
 */
export const findTransaction = async (
  rpc: SolanaRpc,
  signature: string,
  lastValidBlockHeight?: number,
): Promise<TransactionStatus> => {
  const { value } = await rpc
    .getSignatureStatuses([toSignature(signature)], { searchTransactionHistory: true })
    .send();
  const status = value[0];
  if (status) {
    const slot = Number(status.slot);
    if (status.err !== null) {
      return { state: "failed", signature, slot, refusal: refusalOf(status.err) };
    }
    const landed = ["confirmed", "finalized"].includes(status.confirmationStatus ?? "");
    return landed ? { state: "confirmed", signature, slot } : { state: "pending", signature };
  }
  if (lastValidBlockHeight === undefined) return { state: "pending", signature };
  const height = await rpc.getBlockHeight({ commitment: COMMITMENT }).send();
  return height > BigInt(lastValidBlockHeight)
    ? { state: "expired", signature }
    : { state: "pending", signature };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends a signed transaction once and waits until it has landed or expired. The RPC node's own
 * simulation is skipped: the caller has simulated, and a refusal that still happens lands as
 * `failed`, where it stays on record.
 */
export const sendAndWait = async (
  ctx: ClientContext,
  transaction: Transaction,
  lastValidBlockHeight: number,
): Promise<TransactionStatus> => {
  const signature = getSignatureFromTransaction(transaction);
  await ctx.rpc
    .sendTransaction(getBase64EncodedWireTransaction(transaction), {
      encoding: "base64",
      skipPreflight: true,
    })
    .send();
  for (;;) {
    const status = await findTransaction(ctx.rpc, signature, lastValidBlockHeight);
    if (status.state !== "pending") return status;
    await sleep(ctx.pollIntervalMs);
  }
};
