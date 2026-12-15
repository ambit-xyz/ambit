// One pass over ambit-account on devnet: create an account and a mandate rule, pay, then look
// at how each refusal comes back from simulateTransaction and from a landed transaction.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import anchor from "@anchor-lang/core";
import {
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

const { AnchorProvider, BN, Program, Wallet } = anchor;

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const USDC = 1_000_000;
const DAY = 86_400;

const idl = JSON.parse(
  readFileSync(new URL("../../../contracts/solana/target/idl/ambit_account.json", import.meta.url), "utf8"),
);
const owner = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(`${homedir()}/.config/solana/id.json`, "utf8"))),
);
const connection = new Connection(RPC, "confirmed");
const program = new Program(idl, new AnchorProvider(connection, new Wallet(owner), {}));

const pda = (...seeds: (Buffer | Uint8Array)[]) =>
  PublicKey.findProgramAddressSync(seeds, program.programId)[0];
const ruleAddress = (account: PublicKey, id: number) =>
  pda(Buffer.from("rule"), account.toBuffer(), new BN(id).toArrayLike(Buffer, "le", 4));

const agent = Keypair.generate();
const payee = Keypair.generate().publicKey;
const stranger = Keypair.generate().publicKey;
const accountId = Keypair.generate().publicKey.toBytes();
const account = pda(Buffer.from("account"), accountId);
const vault = pda(Buffer.from("vault"), account.toBuffer());
const ownerRule = ruleAddress(account, 0);
const mandateRule = ruleAddress(account, 1);

await sendAndConfirmTransaction(
  connection,
  new Transaction().add(
    SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: agent.publicKey, lamports: 20_000_000 }),
  ),
  [owner],
);

const mint = await createMint(connection, owner, owner.publicKey, null, 6);
const tokenAccount = async (wallet: PublicKey) =>
  (await getOrCreateAssociatedTokenAccount(connection, owner, mint, wallet, true)).address;

const createAccount = await program.methods
  .createAccount([...accountId], { ed25519: [owner.publicKey] })
  .accounts({ payer: owner.publicKey, smartAccount: account, vault, ownerRule })
  .rpc();

const source = await tokenAccount(vault);
const payeeTokens = await tokenAccount(payee);
const strangerTokens = await tokenAccount(stranger);
await mintTo(connection, owner, mint, source, owner, 100 * USDC);

const addRule = await program.methods
  .addContextRule(
    {
      context: { token: { mint } },
      name: [...Buffer.from("spike-mandate".padEnd(32, "_"))],
      validUntil: new BN(Math.floor(Date.now() / 1000) + 30 * DAY),
      signers: [{ ed25519: [agent.publicKey] }],
      policies: [
        {
          payees: [
            { mandateHash: Array(32).fill(0xa1), maxPerPayment: new BN(5 * USDC), payees: [payee] },
          ],
        },
        { spendingLimit: [{ limit: new BN(8 * USDC), periodSeconds: DAY }] },
      ],
    },
    null,
  )
  .accounts({
    payer: owner.publicKey,
    authority: owner.publicKey,
    smartAccount: account,
    ownerRule,
    rule: mandateRule,
    instructions: null,
  })
  .rpc();

const transfer = (amount: number, destination: PublicKey) =>
  program.methods
    .transfer(new BN(amount), null)
    .accounts({
      authority: agent.publicKey,
      smartAccount: account,
      rule: mandateRule,
      vault,
      mint,
      source,
      destination,
      tokenProgram: TOKEN_PROGRAM_ID,
      instructions: null,
    })
    .transaction();

const send = async (tx: Transaction, skipPreflight = false) => {
  const signature = await connection.sendTransaction(tx, [agent], { skipPreflight });
  let landed = null;
  for (let attempt = 0; attempt < 60 && landed === null; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    landed = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
  }
  return { signature, err: landed?.meta?.err ?? null, computeUnits: landed?.meta?.computeUnitsConsumed };
};

const simulate = async (label: string, amount: number, destination: PublicKey) => {
  const tx = await transfer(amount, destination);
  tx.feePayer = agent.publicKey;
  const { value } = await connection.simulateTransaction(tx, [agent]);
  return {
    label,
    err: value.err,
    unitsConsumed: value.unitsConsumed,
    errorLogs: (value.logs ?? []).filter((line) => line.includes("AnchorError")),
  };
};

const paid = await send(await transfer(5 * USDC, payeeTokens));

const refusals = [
  await simulate("unlisted payee", 1 * USDC, strangerTokens),
  await simulate("above the cap per payment", 5 * USDC + 1, payeeTokens),
  await simulate("zero", 0, payeeTokens),
  await simulate("over the period cap", 4 * USDC, payeeTokens),
];
const allowed = await simulate("allowed", 3 * USDC, payeeTokens);
const landedRefusal = await send(await transfer(1 * USDC, strangerTokens), true);

const removeRule = await program.methods
  .removeContextRule(null)
  .accounts({
    authority: owner.publicKey,
    smartAccount: account,
    ownerRule,
    rule: mandateRule,
    rentReceiver: owner.publicKey,
    instructions: null,
  })
  .rpc();
refusals.push(await simulate("after revoke", 1 * USDC, payeeTokens));

const result = {
  rpc: RPC,
  program: program.programId.toBase58(),
  account: account.toBase58(),
  mint: mint.toBase58(),
  transactions: { createAccount, addRule, removeRule },
  paid,
  allowed,
  refusals,
  landedRefusal,
};
const file = new URL(`../results/01-devnet-flow-${Date.now()}.json`, import.meta.url);
writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
