// Puts an account and a mandate on Solana devnet, one step per run, for testing against a real
// rule before the dashboard exists.
//
//   pnpm devnet:mandate account --wallet <keypair file>
//   pnpm devnet:mandate fund    --wallet <keypair file> --account <address> --amount 10
//   pnpm devnet:mandate create  --wallet <keypair file> --account <address> --agent <public key>
//                               --payee <address> [--payee <address>] [--out <file>]
//   pnpm devnet:mandate revoke  --wallet <keypair file> --account <address> --rule <id>
//   pnpm devnet:mandate show    --account <address>
//
// The wallet is the account's owner: it signs every step and pays the fees and rents.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type Mandate, type Period, toBaseUnits } from "@ambit-xyz/mandate";
import {
  keypairWallet,
  type OwnerWallet,
  type SolanaClient,
  solana,
  solanaConfig,
  TransactionRefused,
  tokenAccountAddress,
} from "@ambit-xyz/solana";
import { address } from "@solana/kit";
import { readNetworkEntry } from "../shared/networks.js";
import { assertCluster, DEVNET, loadSolanaNetwork } from "./cluster.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    network: { type: "string", default: DEVNET },
    "rpc-url": { type: "string" },
    wallet: { type: "string" },
    account: { type: "string" },
    asset: { type: "string", default: "USDC" },
    amount: { type: "string" },
    agent: { type: "string" },
    payee: { type: "string", multiple: true },
    id: { type: "string", default: "devnet-test" },
    "per-payment": { type: "string", default: "5" },
    "per-period": { type: "string", default: "20" },
    period: { type: "string", default: "1d" },
    days: { type: "string", default: "30" },
    rule: { type: "string" },
    out: { type: "string" },
  },
});

const DAY_SECONDS = 86_400;

const need = (name: keyof typeof values): string => {
  const value = values[name];
  if (typeof value !== "string" || value === "") throw new Error(`--${name} is required`);
  return value;
};

const wallet = (): Promise<OwnerWallet> =>
  keypairWallet(Uint8Array.from(JSON.parse(readFileSync(need("wallet"), "utf8")) as number[]));

const assetOf = (client: SolanaClient) => {
  const asset = client.assets.find((a) => a.symbol === values.asset);
  if (!asset) throw new Error(`${values.asset} is not an asset of ${client.network}`);
  return asset;
};

const print = (value: unknown): void =>
  console.log(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

const createAccount = async (client: SolanaClient) => {
  const created = await client.createAccount(await wallet());
  const mint = address(assetOf(client).contract);
  const vaultTokenAccount = await tokenAccountAddress(mint, address(created.vault));
  return { ...created, vaultTokenAccount };
};

const fund = async (client: SolanaClient) => {
  const asset = assetOf(client);
  const account = need("account");
  const amount = toBaseUnits(need("amount"), asset.decimals);
  const signature = await client.fund(await wallet(), { account, asset: asset.contract, amount });
  return { signature, account, asset: asset.symbol, amount };
};

const createMandate = async (client: SolanaClient) => {
  const asset = assetOf(client);
  const validUntil = (await client.clusterTime()) + Number(values.days) * DAY_SECONDS;
  const mandate: Mandate = {
    version: "ambit-mandate/0",
    id: need("id"),
    network: client.network,
    account: need("account"),
    agent: { label: need("id"), signer: { type: "ed25519", publicKey: need("agent") } },
    asset: { symbol: asset.symbol, contract: asset.contract },
    limits: {
      maxPerPayment: need("per-payment"),
      maxPerPeriod: need("per-period"),
      period: need("period") as Period,
    },
    payees: values.payee ?? [],
    validUntil: new Date(validUntil * 1000).toISOString(),
    description: "Devnet test mandate",
  };
  const result = await client.createMandate(await wallet(), mandate);
  if (!result.ok) {
    print({ installed: false, errors: result.errors });
    process.exit(1);
  }
  if (values.out) writeFileSync(values.out, `${JSON.stringify(mandate, null, 2)}\n`);
  return { ...result.installed, mandate };
};

const revoke = async (client: SolanaClient) => {
  const account = need("account");
  const ruleId = Number(need("rule"));
  return {
    signature: await client.revokeMandate(await wallet(), account, ruleId),
    account,
    ruleId,
  };
};

const show = async (client: SolanaClient) => {
  const account = need("account");
  return {
    account: await client.readAccount(account),
    mandates: await client.listMandates(account),
  };
};

const STEPS = { account: createAccount, fund, create: createMandate, revoke, show };

const [step] = positionals;
const run = STEPS[step as keyof typeof STEPS];
if (!run) throw new Error(`pick a step: ${Object.keys(STEPS).join(", ")}`);

try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url));
} catch {
  // No .env file: the environment and config/networks.json are enough.
}

const network = loadSolanaNetwork(values.network ?? DEVNET, values["rpc-url"]);
await assertCluster(network);
const client = solana({
  network: network.chain,
  config: solanaConfig(readNetworkEntry(network.chain)),
  rpcUrl: network.rpcUrl,
});

try {
  print(await run(client));
} catch (error) {
  if (!(error instanceof TransactionRefused)) throw error;
  print({ refused: error.refusal, signature: error.signature });
  process.exit(1);
}
