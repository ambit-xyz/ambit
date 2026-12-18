import { readFileSync } from "node:fs";
import type { Mandate } from "@ambit-xyz/mandate";
import {
  type Address,
  address,
  createDefaultRpcTransport,
  createKeyPairSignerFromBytes,
  createSolanaRpcFromTransport,
  generateKeyPairSigner,
  getSignatureFromTransaction,
  type Instruction,
  type KeyPairSigner,
  lamports,
  setTransactionMessageFeePayerSigner,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { getCreateAccountInstruction, getTransferSolInstruction } from "@solana-program/system";
import {
  fetchToken,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { expect } from "vitest";
import type { ClientContext } from "../../src/context.js";
import {
  type BuiltTransfer,
  keypairWallet,
  type RefusalReason,
  SOLANA_DEVNET,
  type SolanaClient,
  solana,
  solanaConfig,
  type TransferRequest,
  tokenAccountAddress,
  vaultAddress,
} from "../../src/index.js";
import { retryWhenRateLimited } from "../../src/rpc.js";
import {
  buildMessage,
  lastValidBlockHeightOf,
  sendAndWait,
  simulate,
} from "../../src/transaction.js";
import { newKey, type TestKey } from "../keys.js";
import { record } from "./summary.js";
import { ambitSignerKey, testWalletKey } from "./wallet.js";

export const DECIMALS = 6;
export const UNIT = 10n ** BigInt(DECIMALS);
export const VAULT_FUNDS = 100n * UNIT;

const networks = JSON.parse(
  readFileSync(new URL("../../../../config/networks.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const deployed = solanaConfig(networks[SOLANA_DEVNET]);
const rpcUrl = process.env.SOLANA_RPC_URL || (deployed.rpcUrl as string);

/** Enough for the fees of a run, and for the rent an agent's own rule would need if it passed. */
const AGENT_LAMPORTS = 20_000_000n;
const FEE_RESERVE_LAMPORTS = 5_000n;

const rpc = createSolanaRpcFromTransport(
  retryWhenRateLimited(createDefaultRpcTransport({ url: rpcUrl })),
);

export type World = {
  ctx: ClientContext;
  client: SolanaClient;
  owner: KeyPairSigner;
  agent: TestKey;
  stranger: TestKey;
  payee: Address;
  mint: Address;
  otherMint: Address;
  account: string;
  vault: Address;
};

/**
 * Signs with `payer` and every signer the instructions carry, and sends through the package's own
 * send path, which polls instead of holding a subscription.
 */
const send = async (ctx: ClientContext, payer: KeyPairSigner, instructions: Instruction[]) => {
  const message = await buildMessage(ctx.rpc, payer.address, instructions);
  const transaction = await signTransactionMessageWithSigners(
    setTransactionMessageFeePayerSigner(payer, message),
  );
  return {
    message,
    signature: getSignatureFromTransaction(transaction),
    status: await sendAndWait(ctx, transaction, lastValidBlockHeightOf(message)),
  };
};

const run = async (ctx: ClientContext, payer: KeyPairSigner, instructions: Instruction[]) => {
  const { status } = await send(ctx, payer, instructions);
  if (status.state !== "confirmed") throw new Error(`setup failed: ${JSON.stringify(status)}`);
};

const createMintInstructions = (payer: KeyPairSigner, mint: KeyPairSigner, rent: bigint) => [
  getCreateAccountInstruction({
    payer,
    newAccount: mint,
    lamports: lamports(rent),
    space: getMintSize(),
    programAddress: TOKEN_PROGRAM_ADDRESS,
  }),
  getInitializeMint2Instruction({
    mint: mint.address,
    decimals: DECIMALS,
    mintAuthority: payer.address,
    freezeAuthority: null,
  }),
];

export const createWorld = async (): Promise<World> => {
  const ctx: ClientContext = {
    network: SOLANA_DEVNET,
    programAddress: address(deployed.programs.ambitAccount as string),
    ambitSigner: deployed.ambitSigner === null ? null : address(deployed.ambitSigner),
    assets: [],
    rpc,
    pollIntervalMs: 1_000,
  };
  const owner = await createKeyPairSignerFromBytes(testWalletKey());
  const [agent, stranger] = [await newKey(), await newKey()];
  const mintKey = await generateKeyPairSigner();
  const otherMintKey = await generateKeyPairSigner();
  const payeeKey = await generateKeyPairSigner();
  const payee = payeeKey.address;
  const mint = mintKey.address;
  const otherMint = otherMintKey.address;

  const mintRent = await rpc.getMinimumBalanceForRentExemption(BigInt(getMintSize())).send();
  await run(ctx, owner, [
    ...createMintInstructions(owner, mintKey, mintRent),
    ...createMintInstructions(owner, otherMintKey, mintRent),
    ...[agent, stranger].map((key) =>
      getTransferSolInstruction({
        source: owner,
        destination: key.address,
        amount: AGENT_LAMPORTS,
      }),
    ),
  ]);

  const client = solana({
    network: SOLANA_DEVNET,
    config: { ...deployed, assets: [{ symbol: "USDC", contract: mint, decimals: DECIMALS }] },
    rpcUrl,
  });
  const { account } = await client.createAccount(await keypairWallet(testWalletKey()));
  const vault = await vaultAddress(ctx.programAddress, address(account));

  const tokenAccount = async (ofMint: Address, holder: Address) =>
    getCreateAssociatedTokenIdempotentInstruction({
      payer: owner,
      ata: await tokenAccountAddress(ofMint, holder),
      owner: holder,
      mint: ofMint,
    });
  const mintInto = async (ofMint: Address, amount: bigint) =>
    getMintToInstruction({
      mint: ofMint,
      token: await tokenAccountAddress(ofMint, vault),
      mintAuthority: owner,
      amount,
    });
  await run(
    ctx,
    owner,
    await Promise.all([
      tokenAccount(mint, payee),
      tokenAccount(otherMint, payee),
      tokenAccount(mint, stranger.address),
      tokenAccount(otherMint, vault),
      mintInto(mint, VAULT_FUNDS),
      mintInto(otherMint, VAULT_FUNDS),
    ]),
  );

  return { ctx, client, owner, agent, stranger, payee, mint, otherMint, account, vault };
};

export const sweep = async ({ ctx, owner, agent, stranger }: World): Promise<void> => {
  for (const key of [agent, stranger]) {
    const { value: balance } = await rpc.getBalance(key.address).send();
    const amount = balance - FEE_RESERVE_LAMPORTS;
    if (amount <= 0n) continue;
    await run(ctx, key.signer, [
      getTransferSolInstruction({ source: key.signer, destination: owner.address, amount }),
    ]);
  }
};

export const mandateFor = (
  world: World,
  id: string,
  validUntil: number,
  limits: Mandate["limits"],
): Mandate => ({
  version: "ambit-mandate/0",
  id,
  network: SOLANA_DEVNET,
  account: world.account,
  agent: {
    label: "matrix-agent",
    signer: { type: "ed25519", publicKey: world.agent.address },
  },
  asset: { symbol: "USDC", contract: world.mint },
  limits,
  payees: [world.payee],
  validUntil: new Date(validUntil * 1000).toISOString().replace(".000Z", "Z"),
  description: "Rule matrix on devnet",
});

export const install = async (world: World, mandate: Mandate): Promise<number> => {
  const result = await world.client.createMandate(world.owner, mandate);
  if (!result.ok) throw new Error(`mandate refused: ${JSON.stringify(result.errors)}`);
  record(`install ${mandate.id}`, result.installed.signature, "confirmed");
  return result.installed.ruleId;
};

export const balanceOf = async (mint: Address, holder: Address): Promise<bigint> =>
  (await fetchToken(rpc, await tokenAccountAddress(mint, holder))).data.amount;

export const transferOf = (
  world: World,
  ruleId: number,
  amount: bigint,
  overrides: Partial<TransferRequest> = {},
): TransferRequest => ({
  account: world.account,
  ruleId,
  agent: world.agent.address,
  asset: world.mint,
  to: world.payee,
  amount,
  ...overrides,
});

const keyOf = (world: World, signer: string): TestKey => {
  const key = [world.agent, world.stranger].find((k) => k.address === signer);
  if (!key) throw new Error(`no test key for ${signer}`);
  return key;
};

/** Signs as the agent, then as Ambit: what a payment under a mandate needs before it is sent. */
const signPayment = async (world: World, request: TransferRequest, built: BuiltTransfer) => {
  const { client } = world;
  const signed = await client.signTransfer(built, keyOf(world, request.agent).secretKey);
  const transaction = await client.addAmbitSignature(signed.transaction, ambitSignerKey());
  return { ...signed, transaction };
};

export const expectPaid = async (world: World, label: string, request: TransferRequest) => {
  const { client } = world;
  const payee = address(request.to);
  const mint = address(request.asset);
  const before = await balanceOf(mint, payee);

  const built = await client.buildTransfer(request);
  expect(await client.simulateTransfer(built)).toMatchObject({ ok: true });
  const signed = await signPayment(world, request, built);
  const status = await client.submitTransfer(signed);
  record(label, signed.signature, status.state);

  expect(status).toMatchObject({ state: "confirmed", signature: signed.signature });
  expect(await client.findPayment(signed.signature)).toMatchObject({ state: "confirmed" });
  expect(await balanceOf(mint, payee)).toBe(before + request.amount);
};

/**
 * A payment that must be refused. The simulation names the reason, and the same transaction sent
 * anyway fails on the chain with the same code and moves nothing.
 */
export const expectRefused = async (
  world: World,
  label: string,
  request: TransferRequest,
  reason: RefusalReason,
) => {
  const { client } = world;
  const mint = address(request.asset);
  const vaultBefore = await balanceOf(mint, world.vault);

  const built = await client.buildTransfer(request);
  const simulation = await client.simulateTransfer(built);
  expect(simulation).toMatchObject({ ok: false, refusal: { reason } });

  const signed = await signPayment(world, request, built);
  const status = await client.submitTransfer(signed);
  record(label, signed.signature, `${status.state}: ${reason}`);

  expect(status).toMatchObject({ state: "failed", refusal: { reason } });
  expect(await client.findPayment(signed.signature)).toMatchObject({
    state: "failed",
    refusal: { reason },
  });
  expect(await balanceOf(mint, world.vault)).toBe(vaultBefore);
};

export const expectInstructionRefused = async (
  world: World,
  label: string,
  signer: KeyPairSigner,
  instruction: Instruction,
  reason: RefusalReason,
) => {
  const { ctx } = world;
  const unsigned = await buildMessage(ctx.rpc, signer.address, [instruction]);
  expect(await simulate(ctx.rpc, unsigned)).toMatchObject({ ok: false, refusal: { reason } });

  const { signature, status } = await send(ctx, signer, [instruction]);
  record(label, signature, `${status.state}: ${reason}`);
  expect(status).toMatchObject({ state: "failed", refusal: { reason } });
};
