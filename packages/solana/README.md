# @ambit-xyz/solana

The client for the `ambit-account` program (`contracts/solana/ambit-account`), and the only
package under `packages/` that imports a Solana SDK. It turns a mandate into a rule, reads accounts
and mandates, runs the owner's calls with a wallet the caller passes, and builds, simulates, signs
and sends an agent's payment, which also needs the signature of the network's Ambit signer.

It depends on `@ambit-xyz/mandate` only. Its callers use it directly, with plain data in and out:
addresses are base58 strings, amounts are `bigint` base units, times are Unix seconds.

```ts
import { solana, solanaConfig, SOLANA_DEVNET } from "@ambit-xyz/solana";

const client = solana({
  network: SOLANA_DEVNET,
  config: solanaConfig(networks[SOLANA_DEVNET]), // the entry of config/networks.json
});
```

`rpcUrl` overrides the config's RPC URL, for a provider URL that carries an API key.

## Layout

| Path             | What                                                             |
| ---------------- | ---------------------------------------------------------------- |
| `idl/`           | The program's Anchor IDL, copied from `anchor build`             |
| `src/generated/` | Accounts, instructions, types and errors, generated from the IDL |
| `src/utils/`     | Program and token account addresses                              |
| `src/rpc.ts`     | The RPC client, which sends again when a node answers 429        |
| `src/compile.ts` | Mandate to `add_context_rule`, pure                              |
| `src/reads.ts`   | Accounts, rules and mandates from the chain                      |
| `src/owner.ts`   | Create account, install and revoke a mandate, fund, withdraw     |
| `src/payment.ts` | Build, simulate, sign as agent and as Ambit, submit, find        |
| `src/refusal.ts` | Transaction errors to a reason and a plain sentence              |
| `src/profile.ts` | The Solana format profile that `validateMandate` takes           |
| `src/network.ts` | Checks a `solana:*` entry of `config/networks.json`              |

## The generated client

The package is built on `@solana/kit`. Everything that follows the program's layout (account
decoders, instruction builders, argument types, error codes) is generated from `idl/` by Codama and
committed in `src/generated/`. Nothing there is edited by hand. It is exported as `program`.

After a change to the program:

```sh
cd contracts/solana && anchor build
cp target/idl/ambit_account.json ../../packages/solana/idl/
pnpm --filter @ambit-xyz/solana generate
```

CI generates again and fails when `src/generated/` differs from what the committed IDL gives.

## Mandate to rule

`compile(mandate, ctx)` validates a mandate with the Solana profile and returns the
`add_context_rule` instruction that installs it, as plain data: program ID, accounts and data
bytes. It reads no network and no clock, so the same mandate and context always give the same
bytes. `tests/fixtures/solana/compile-vectors.json` pins them, written by a second implementation
in Python (`scripts/solana-compile-vectors.py`).

| Mandate                         | On the rule                                                  |
| ------------------------------- | ------------------------------------------------------------ |
| `account`                       | The `SmartAccount` the rule is added to                      |
| `asset.contract`                | The rule's context: transfers of this mint only              |
| `agent.signer.publicKey`        | The rule's only signer                                       |
| `payees`                        | Wallet addresses in the payee policy                         |
| `limits.maxPerPayment`          | Payee policy, base units                                     |
| `limits.maxPerPeriod`, `period` | Spending limit over a rolling window of 3,600 to 2,592,000 s |
| `validUntil`                    | The rule's end, Unix seconds, inclusive                      |
| `id`                            | The rule's name, padded with zeros to 32 bytes               |
| Hash of the mandate             | Stored in the payee policy                                   |

A mandate is installed in one owner transaction. There is no update: a change is a revoke and a
new mandate.

## Reads

```ts
await client.readAccount(account); // next rule ID, vault address, or null
await client.listMandates(account); // every mandate on the assets the network lists
await client.readMandate(account, ruleId); // one mandate, or null
```

A mandate comes back as `OnChainMandate`: agents, payees, caps, the end date, what the period
has `spent` at the cluster's current time by the program's own window rule, and the vault's
`balance`. Rules are read by address from 0 to the account's next rule ID, so no index of the
program's accounts is needed. `readMandate` is one RPC call.

## Owner calls

The owner signs with a wallet the caller passes: a transaction signer of `@solana/kit`, which a
wallet connected through the wallet standard gives. `await keypairWallet(secretKey)` makes one from
a key, for scripts and tests.

```ts
const { account } = await client.createAccount(wallet); // and the vault's token accounts
await client.fund(wallet, { account, asset: mint, amount: 10_000_000n });
const result = await client.createMandate(wallet, mandate); // { ok, installed } or { ok: false, errors }
await client.revokeMandate(wallet, account, ruleId);
await client.withdraw(wallet, { account, asset: mint, amount: 1_000_000n });
```

Each call simulates first and throws `TransactionRefused`, with the reason, before the wallet is
asked to sign. `createMandate` validates against the cluster's clock, since that is the clock the
program compares the end date with.

## Agent payment

```ts
const built = await client.buildTransfer({
  account,
  ruleId,
  agent,
  asset: mint,
  to: payee,
  amount,
});
const simulation = await client.simulateTransfer(built); // { ok } or { ok: false, refusal }
const signed = await client.signTransfer(built, agentSecretKey); // signed.signature identifies the payment
const transaction = await client.addAmbitSignature(signed.transaction, ambitSignerSecretKey);
const status = await client.submitTransfer({ ...signed, transaction }); // confirmed, failed or expired
await client.findPayment(signed.signature, signed.lastValidBlockHeight);
```

The program pays under a mandate rule only in a transaction that two keys signed: a signer of the
rule, which is the agent, and the network's Ambit signer (`client.ambitSigner`, the `ambitSigner`
of `config/networks.json`, which is the `AMBIT_SIGNER` the program is built with). `buildTransfer`
names both as signers and returns the transaction unsigned. The agent signs first, then the
service that holds the Ambit signer's key. An owner's `withdraw` needs neither: the owner's signer
alone is enough.

When the agent signs elsewhere, the transaction travels in the base64 wire format:

```ts
const wire = client.transactionToWire(built); // unsigned, for the agent's wallet
// ... the agent signs and returns the transaction ...
const returned = client.transactionFromWire(returnedWire);
if (!client.sameMessage(built, returned)) throw new Error("not the transaction that was built");
const transaction = await client.addAmbitSignature(returned, ambitSignerSecretKey);
```

`sameMessage` compares message bytes only. `addAmbitSignature` refuses a transaction the key is
not a signer of, and one where another signature is missing or does not verify.

- `to` is the payee's wallet. The payment goes to its associated token account for the asset,
  which must exist: the program creates no token accounts.
- The agent key signs and pays the fee, so it needs a little SOL. The Ambit signer pays nothing.
- The signature is known before anything is sent. Record it first: a payment whose outcome was
  never seen is then found with `findPayment`.
- `submitTransfer` sends once and does not ask the RPC node to simulate again. A payment the
  chain refuses after it was sent lands as `failed`, with the fee paid and the reason on record.
  A payment whose blockhash expired without landing is `expired`: nothing changed, and it can no
  longer land.

## Refusals

`refusalOf` maps a transaction error to `{ reason, message, code }`. The reasons a payment can
meet:

| Reason                | Program error                                          | Code |
| --------------------- | ------------------------------------------------------ | ---- |
| `ruleNotFound`        | `RuleNotFound`                                         | 6000 |
| `expired`             | `RuleExpired`                                          | 6001 |
| `noSigner`            | `NoSigner`                                             | 6002 |
| `ruleNotApplicable`   | `WrongContext`                                         | 6003 |
| `payeeNotAllowed`     | `PayeeNotAllowed`                                      | 6004 |
| `amountNotPositive`   | `AmountNotPositive`                                    | 6005 |
| `amountAboveCap`      | `AmountAboveCap`                                       | 6006 |
| `periodCapReached`    | `PeriodCapReached`                                     | 6007 |
| `periodHistoryFull`   | `PeriodHistoryFull`                                    | 6008 |
| `ambitSignerMissing`  | `AmbitSignerMissing`                                   | 6019 |
| `insufficientBalance` | SPL Token, in the program                              | 1    |
| `payeeCannotReceive`  | The payee's token account is missing (simulation only) | 3012 |
| `feeNotCovered`       | The fee payer holds too little SOL                     | none |

Codes 6009 to 6018 are mistakes in an owner call and keep the program's names. Anything else is
`unknown`, with the raw error in `detail`.

## Tests

```sh
pnpm test                                             # offline, with the rest of the workspace
SOLANA_DEVNET_WALLET=<keypair file> pnpm test:devnet  # the rule matrix on devnet, about 2 minutes
```

The rule matrix also needs `SOLANA_DEVNET_AMBIT_SIGNER`, the keypair file of the Ambit signer the
program on devnet is built with, to sign its payments.

The offline tests replay accounts read from devnet once (`tests/fixtures/solana/devnet-accounts.json`).
After a deployment under a new program address, or a change of an account layout, write that file
again with `pnpm --filter @ambit-xyz/solana capture:replay`. It takes the same two environment
variables as the rule matrix, creates a new account and mandate on devnet and makes two payments.

The rule matrix runs against the program deployed on devnet, with a new account and two new test
tokens per run: one stands for USDC, the other is a token the mandate does not cover. For every
check `transfer` makes it sends one payment that passes and one that is refused. A refused payment
is checked three ways: the simulation names the reason, the same transaction sent anyway fails on
the chain with that reason, and the vault's balance did not move. It also covers an agent trying
to add or remove a rule, the end date, revoke, and the owner's withdrawal.

The wallet pays the fees and rents, a few hundredths of a SOL per run, and gets back what the
run's keys did not spend. `SOLANA_RPC_URL` overrides the RPC.
