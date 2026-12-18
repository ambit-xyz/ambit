import type { ChainId } from "@ambit-xyz/mandate";
import { profileCovers } from "@ambit-xyz/mandate";
import { address } from "@solana/kit";
import type { CompiledMandate } from "./compile.js";
import type { ClientContext, SolanaRpc } from "./context.js";
import type { SolanaNetworkConfig } from "./network.js";
import {
  compileMandate,
  createAccount,
  createMandate,
  fund,
  installMandate,
  type OwnerWallet,
  revokeMandate,
  type VaultTransfer,
  withdraw,
} from "./owner.js";
import {
  addAmbitSignature,
  type BuiltTransfer,
  buildTransfer,
  findPayment,
  type SignedTransfer,
  sameMessage,
  signTransfer,
  simulateTransfer,
  submitTransfer,
  type TransferRequest,
  transactionFromWire,
  transactionToWire,
} from "./payment.js";
import { solanaProfile } from "./profile.js";
import { clusterTime, listMandates, listRules, readAccount, readMandate } from "./reads.js";
import { createRpc } from "./rpc.js";

const DEFAULT_POLL_INTERVAL_MS = 1_000;

export type SolanaClientOptions = {
  network: ChainId;
  config: SolanaNetworkConfig;
  rpcUrl?: string;
  rpc?: SolanaRpc;
  pollIntervalMs?: number;
};

const contextOf = (options: SolanaClientOptions): ClientContext => {
  const { network, config } = options;
  if (!profileCovers(solanaProfile, network)) throw new Error(`${network} is not a Solana network`);
  const programId = config.programs.ambitAccount;
  if (programId === null) throw new Error(`ambit-account is not deployed on ${network}`);
  const rpcUrl = options.rpcUrl ?? config.rpcUrl;
  if (!options.rpc && !rpcUrl) throw new Error(`${network} has no RPC URL`);
  return {
    network,
    programAddress: address(programId),
    ambitSigner: config.ambitSigner === null ? null : address(config.ambitSigner),
    assets: config.assets,
    rpc: options.rpc ?? createRpc(rpcUrl as string),
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
  };
};

/**
 * The client for `ambit-account` on one Solana network. It reads on its own, writes for an owner
 * only through the wallet the caller passes, and signs a payment only with the agent key or the
 * Ambit signer key the caller passes.
 */
export const solana = (options: SolanaClientOptions) => {
  const ctx = contextOf(options);
  return {
    network: ctx.network,
    programId: ctx.programAddress as string,
    assets: ctx.assets,
    ambitSigner: ctx.ambitSigner as string | null,

    clusterTime: () => clusterTime(ctx),
    readAccount: (account: string) => readAccount(ctx, account),
    listRules: (account: string) => listRules(ctx, account),
    listMandates: (account: string) => listMandates(ctx, account),
    readMandate: (account: string, ruleId: number) => readMandate(ctx, account, ruleId),

    createAccount: (wallet: OwnerWallet, accountId?: Uint8Array) =>
      createAccount(ctx, wallet, accountId),
    compileMandate: (mandate: unknown, owner: string) => compileMandate(ctx, mandate, owner),
    installMandate: (wallet: OwnerWallet, compiled: CompiledMandate) =>
      installMandate(ctx, wallet, compiled),
    createMandate: (wallet: OwnerWallet, mandate: unknown) => createMandate(ctx, wallet, mandate),
    revokeMandate: (wallet: OwnerWallet, account: string, ruleId: number) =>
      revokeMandate(ctx, wallet, account, ruleId),
    fund: (wallet: OwnerWallet, transfer: VaultTransfer) => fund(ctx, wallet, transfer),
    withdraw: (wallet: OwnerWallet, transfer: VaultTransfer & { to?: string }) =>
      withdraw(ctx, wallet, transfer),

    buildTransfer: (request: TransferRequest) => buildTransfer(ctx, request),
    simulateTransfer: (built: BuiltTransfer) => simulateTransfer(ctx, built),
    signTransfer,
    sameMessage,
    addAmbitSignature,
    transactionToWire,
    transactionFromWire,
    submitTransfer: (signed: SignedTransfer) => submitTransfer(ctx, signed),
    findPayment: (signature: string, lastValidBlockHeight?: number) =>
      findPayment(ctx, signature, lastValidBlockHeight),
  };
};

export type SolanaClient = ReturnType<typeof solana>;
