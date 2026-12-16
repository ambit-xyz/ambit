import {
  address,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  getSignatureFromTransaction,
  signTransaction,
  type Transaction,
} from "@solana/kit";
import type { ClientContext } from "./context.js";
import { getTransferInstructionAsync } from "./generated/index.js";
import {
  buildMessage,
  findTransaction,
  lastValidBlockHeightOf,
  type Message,
  type Simulation,
  sendAndWait,
  simulate,
  type TransactionStatus,
} from "./transaction.js";
import { ruleAddress, tokenAccountAddress, vaultAddress } from "./utils/address.js";

export type TransferRequest = {
  account: string;
  ruleId: number;
  /** The agent's public key. It signs the transaction and pays its fee. */
  agent: string;
  asset: string;
  /** The payee's wallet address. */
  to: string;
  /** Base units. */
  amount: bigint;
};

export type BuiltTransfer = {
  message: Message;
  lastValidBlockHeight: number;
  agent: string;
  destination: string;
};

export type SignedTransfer = {
  signature: string;
  transaction: Transaction;
  lastValidBlockHeight: number;
};

/**
 * Builds the `transfer` transaction, unsigned. The payment goes to the payee's associated token
 * account for the asset. The program does not create it: a payee without one cannot be paid.
 */
export const buildTransfer = async (
  ctx: ClientContext,
  request: TransferRequest,
): Promise<BuiltTransfer> => {
  const { programAddress } = ctx;
  const agent = address(request.agent);
  const account = address(request.account);
  const mint = address(request.asset);
  const destination = await tokenAccountAddress(mint, address(request.to));
  const instruction = await getTransferInstructionAsync(
    {
      authority: createNoopSigner(agent),
      smartAccount: account,
      rule: await ruleAddress(programAddress, account, request.ruleId),
      mint,
      source: await tokenAccountAddress(mint, await vaultAddress(programAddress, account)),
      destination,
      amount: request.amount,
      assertion: null,
    },
    { programAddress },
  );
  const message = await buildMessage(ctx.rpc, agent, [instruction]);
  return {
    message,
    lastValidBlockHeight: lastValidBlockHeightOf(message),
    agent: request.agent,
    destination,
  };
};

export const simulateTransfer = (ctx: ClientContext, built: BuiltTransfer): Promise<Simulation> =>
  simulate(ctx.rpc, built.message);

/**
 * Signs with the agent's 64-byte secret key. The signature identifies the payment from here on:
 * record it before submitting, so a payment whose outcome was never seen can be found again.
 */
export const signTransfer = async (
  built: BuiltTransfer,
  secretKey: Uint8Array,
): Promise<SignedTransfer> => {
  const signer = await createKeyPairSignerFromBytes(secretKey);
  if (signer.address !== built.agent) {
    throw new Error("the secret key is not the agent's the transfer was built for");
  }
  const transaction = await signTransaction([signer.keyPair], compileTransaction(built.message));
  return {
    signature: getSignatureFromTransaction(transaction),
    transaction,
    lastValidBlockHeight: built.lastValidBlockHeight,
  };
};

export const submitTransfer = (
  ctx: ClientContext,
  signed: SignedTransfer,
): Promise<TransactionStatus> => sendAndWait(ctx, signed.transaction, signed.lastValidBlockHeight);

export const findPayment = (
  ctx: ClientContext,
  signature: string,
  lastValidBlockHeight?: number,
): Promise<TransactionStatus> => findTransaction(ctx.rpc, signature, lastValidBlockHeight);
