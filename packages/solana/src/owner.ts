import type { MandateError } from "@ambit-xyz/mandate";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  type Address,
  address,
  addSignersToTransactionMessage,
  createKeyPairSignerFromBytes,
  getSignatureFromTransaction,
  type Instruction,
  isAddress,
  signTransactionMessageWithSigners,
  type TransactionModifyingSigner,
  type TransactionPartialSigner,
} from "@solana/kit";
import {
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import { type CompiledMandate, type CompileResult, compile } from "./compile.js";
import type { ClientContext } from "./context.js";
import {
  getCreateAccountInstructionAsync,
  getRemoveContextRuleInstruction,
  getTransferInstructionAsync,
  ruleSigner,
} from "./generated/index.js";
import { clusterTime, readAccount } from "./reads.js";
import {
  buildMessage,
  lastValidBlockHeightOf,
  sendAndWait,
  simulate,
  TransactionRefused,
} from "./transaction.js";
import {
  ACCOUNT_ID_SIZE,
  accountAddress,
  OWNER_RULE_ID,
  ruleAddress,
  tokenAccountAddress,
  vaultAddress,
} from "./utils/address.js";

/**
 * The owner's wallet, as a transaction signer of `@solana/kit`: it signs, the client never sees
 * the key. A wallet connected through the wallet standard gives one.
 */
export type OwnerWallet = TransactionPartialSigner | TransactionModifyingSigner;

export const keypairWallet = (secretKey: Uint8Array): Promise<OwnerWallet> =>
  createKeyPairSignerFromBytes(secretKey);

/**
 * Simulates, has the wallet sign, sends and waits. A refusal found by the simulation is thrown
 * before the wallet is asked to sign.
 */
const execute = async (
  ctx: ClientContext,
  wallet: OwnerWallet,
  instructions: Instruction[],
): Promise<string> => {
  const message = await buildMessage(ctx.rpc, wallet.address, instructions);
  const simulation = await simulate(ctx.rpc, message);
  if (!simulation.ok) throw new TransactionRefused(simulation.refusal, null);

  const transaction = await signTransactionMessageWithSigners(
    addSignersToTransactionMessage([wallet], message),
  );
  const signature = getSignatureFromTransaction(transaction);
  const status = await sendAndWait(ctx, transaction, lastValidBlockHeightOf(message));
  if (status.state === "failed") throw new TransactionRefused(status.refusal, signature);
  if (status.state !== "confirmed") {
    throw new Error(`transaction ${signature} expired before it landed: nothing changed`);
  }
  return signature;
};

const assetOf = (ctx: ClientContext, mint: string) => {
  const asset = ctx.assets.find((a) => a.contract === mint);
  if (!asset) throw new Error(`${mint} is not an asset of ${ctx.network}`);
  return asset;
};

const tokenAccountFor = (wallet: OwnerWallet, mint: Address, owner: Address, ata: Address) =>
  getCreateAssociatedTokenIdempotentInstruction({ payer: wallet, ata, owner, mint });

export type CreatedAccount = {
  signature: string;
  account: string;
  vault: string;
  /** 64 hex characters. */
  accountId: string;
};

/**
 * Creates a smart account owned by the wallet, and the vault's token account for every asset the
 * network lists, in one transaction. `accountId` is 32 random bytes unless given.
 */
export const createAccount = async (
  ctx: ClientContext,
  wallet: OwnerWallet,
  accountId: Uint8Array = crypto.getRandomValues(new Uint8Array(ACCOUNT_ID_SIZE)),
): Promise<CreatedAccount> => {
  const { programAddress } = ctx;
  const account = await accountAddress(programAddress, accountId);
  const vault = await vaultAddress(programAddress, account);
  const create = await getCreateAccountInstructionAsync(
    { payer: wallet, accountId, ownerSigner: ruleSigner("Ed25519", [wallet.address]) },
    { programAddress },
  );
  const tokenAccounts = await Promise.all(
    ctx.assets.map(async (asset) => {
      const mint = address(asset.contract);
      return tokenAccountFor(wallet, mint, vault, await tokenAccountAddress(mint, vault));
    }),
  );
  const signature = await execute(ctx, wallet, [create, ...tokenAccounts]);
  return { signature, account, vault, accountId: bytesToHex(accountId) };
};

/**
 * Compiles a mandate against the chain as it is now: the account's next rule ID and the cluster's
 * time. `owner` is the wallet address that will sign the install.
 */
export const compileMandate = async (
  ctx: ClientContext,
  mandate: unknown,
  owner: string,
): Promise<CompileResult> => {
  const account = (mandate as { account?: unknown } | null)?.account;
  const [info, now] = await Promise.all([
    typeof account === "string" && isAddress(account) ? readAccount(ctx, account) : null,
    clusterTime(ctx),
  ]);
  const result = await compile(mandate, {
    network: ctx.network,
    assets: ctx.assets,
    now: new Date(now * 1000),
    programId: ctx.programAddress,
    ruleId: info?.nextRuleId ?? 0,
    owner,
  });
  if (result.ok && !info) throw new Error(`${result.compiled.account} is not a smart account`);
  return result;
};

export type InstalledMandate = {
  signature: string;
  ruleId: number;
  rule: string;
  mandateHash: string;
};

export const installMandate = async (
  ctx: ClientContext,
  wallet: OwnerWallet,
  compiled: CompiledMandate,
): Promise<InstalledMandate> => {
  const signature = await execute(ctx, wallet, [compiled.instruction]);
  const { ruleId, rule, mandateHash } = compiled;
  return { signature, ruleId, rule, mandateHash };
};

export type CreateMandateResult =
  | { ok: true; installed: InstalledMandate }
  | { ok: false; errors: MandateError[] };

export const createMandate = async (
  ctx: ClientContext,
  wallet: OwnerWallet,
  mandate: unknown,
): Promise<CreateMandateResult> => {
  const result = await compileMandate(ctx, mandate, wallet.address);
  if (!result.ok) return result;
  return { ok: true, installed: await installMandate(ctx, wallet, result.compiled) };
};

export const revokeMandate = async (
  ctx: ClientContext,
  wallet: OwnerWallet,
  account: string,
  ruleId: number,
): Promise<string> => {
  const { programAddress } = ctx;
  const smartAccount = address(account);
  const remove = getRemoveContextRuleInstruction(
    {
      authority: wallet,
      smartAccount,
      ownerRule: await ruleAddress(programAddress, smartAccount, OWNER_RULE_ID),
      rule: await ruleAddress(programAddress, smartAccount, ruleId),
      rentReceiver: wallet.address,
      assertion: null,
    },
    { programAddress },
  );
  return execute(ctx, wallet, [remove]);
};

export type VaultTransfer = { account: string; asset: string; amount: bigint };

export const fund = async (
  ctx: ClientContext,
  wallet: OwnerWallet,
  { account, asset, amount }: VaultTransfer,
): Promise<string> => {
  const mint = address(asset);
  const vault = await vaultAddress(ctx.programAddress, address(account));
  const pay = getTransferCheckedInstruction({
    source: await tokenAccountAddress(mint, wallet.address),
    mint,
    destination: await tokenAccountAddress(mint, vault),
    authority: wallet,
    amount,
    decimals: assetOf(ctx, asset).decimals,
  });
  return execute(ctx, wallet, [pay]);
};

/**
 * Takes funds out of the vault under the owner's Default rule, to the token account of `to`,
 * which is created when missing. `to` is the wallet itself unless given.
 */
export const withdraw = async (
  ctx: ClientContext,
  wallet: OwnerWallet,
  { account, asset, amount, to }: VaultTransfer & { to?: string },
): Promise<string> => {
  const { programAddress } = ctx;
  const mint = address(asset);
  const smartAccount = address(account);
  const recipient = to === undefined ? wallet.address : address(to);
  const destination = await tokenAccountAddress(mint, recipient);
  const transfer = await getTransferInstructionAsync(
    {
      authority: wallet,
      smartAccount,
      rule: await ruleAddress(programAddress, smartAccount, OWNER_RULE_ID),
      mint,
      source: await tokenAccountAddress(mint, await vaultAddress(programAddress, smartAccount)),
      destination,
      amount,
      assertion: null,
    },
    { programAddress },
  );
  return execute(ctx, wallet, [tokenAccountFor(wallet, mint, recipient, destination), transfer]);
};
