import {
  type Address,
  address,
  assertIsFullySignedTransaction,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  partiallySignTransaction,
  type Transaction,
  verifySignature,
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
  /** The second key that must sign before the transaction can be sent. */
  ambitSigner: string;
  destination: string;
};

export type SignedTransfer = {
  signature: string;
  transaction: Transaction;
  lastValidBlockHeight: number;
};

/**
 * Builds the `transfer` transaction of a payment under a mandate, unsigned. The agent pays the
 * fee. The transaction needs two signatures: the agent's, then the Ambit signer's. The payment
 * goes to the payee's associated token account for the asset. The program does not create it: a
 * payee without one cannot be paid.
 */
export const buildTransfer = async (
  ctx: ClientContext,
  request: TransferRequest,
): Promise<BuiltTransfer> => {
  const { programAddress, ambitSigner } = ctx;
  if (ambitSigner === null) throw new Error(`${ctx.network} has no Ambit signer`);
  const agent = address(request.agent);
  const account = address(request.account);
  const mint = address(request.asset);
  const destination = await tokenAccountAddress(mint, address(request.to));
  const instruction = await getTransferInstructionAsync(
    {
      authority: createNoopSigner(agent),
      ambitSigner: createNoopSigner(ambitSigner),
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
    ambitSigner,
    destination,
  };
};

export const simulateTransfer = (ctx: ClientContext, built: BuiltTransfer): Promise<Simulation> =>
  simulate(ctx.rpc, built.message);

/**
 * Signs with the agent's 64-byte secret key. The signature identifies the payment from here on:
 * record it before submitting, so a payment whose outcome was never seen can be found again. The
 * transaction still lacks the Ambit signer's signature and cannot be submitted yet.
 */
export const signTransfer = async (
  built: BuiltTransfer,
  secretKey: Uint8Array,
): Promise<SignedTransfer> => {
  const signer = await createKeyPairSignerFromBytes(secretKey);
  if (signer.address !== built.agent) {
    throw new Error("the secret key is not the agent's the transfer was built for");
  }
  const transaction = await partiallySignTransaction(
    [signer.keyPair],
    compileTransaction(built.message),
  );
  return {
    signature: getSignatureFromTransaction(transaction),
    transaction,
    lastValidBlockHeight: built.lastValidBlockHeight,
  };
};

const transactionOf = (source: BuiltTransfer | Transaction): Transaction =>
  "messageBytes" in source ? source : compileTransaction(source.message);

/** The transaction in the base64 wire format, with empty signatures where a signer has not signed. */
export const transactionToWire = (source: BuiltTransfer | Transaction): string =>
  getBase64EncodedWireTransaction(transactionOf(source));

export const transactionFromWire = (wire: string): Transaction =>
  getTransactionDecoder().decode(getBase64Encoder().encode(wire));

/**
 * Whether a transaction that came back signed is byte for byte the message that was built:
 * same accounts, same instructions, same blockhash. It says nothing about the signatures.
 */
export const sameMessage = (built: BuiltTransfer | Transaction, signed: Transaction): boolean => {
  const expected = transactionOf(built).messageBytes;
  const actual = signed.messageBytes;
  return expected.length === actual.length && expected.every((byte, i) => byte === actual[i]);
};

const hasSigned = async (transaction: Transaction, signer: Address): Promise<boolean> => {
  const signature = transaction.signatures[signer];
  if (!signature) return false;
  const key = await getPublicKeyFromAddress(signer);
  return verifySignature(key, signature, transaction.messageBytes);
};

/**
 * Adds the Ambit signer's signature, with its 64-byte secret key, to a transaction every other
 * signer has already signed. It refuses a transaction the key is not a signer of, and one where
 * another signature is missing or does not verify, so the Ambit signer always signs last.
 */
export const addAmbitSignature = async (
  transaction: Transaction,
  ambitSignerSecretKey: Uint8Array,
): Promise<Transaction> => {
  const ambitSigner = await createKeyPairSignerFromBytes(ambitSignerSecretKey);
  const signers = Object.keys(transaction.signatures) as Address[];
  if (!signers.includes(ambitSigner.address)) {
    throw new Error("the Ambit signer is not a signer of the transaction");
  }
  for (const signer of signers.filter((signer) => signer !== ambitSigner.address)) {
    if (!(await hasSigned(transaction, signer))) {
      throw new Error(`${signer} has not signed the transaction`);
    }
  }
  const signed = await partiallySignTransaction([ambitSigner.keyPair], transaction);
  assertIsFullySignedTransaction(signed);
  return signed;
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
