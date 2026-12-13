# @ambit-xyz/stellar

Everything in Ambit that knows Stellar, and the only package under `packages/` that imports
`@stellar/stellar-sdk`: the mandate compiler, the network config for `stellar:*` networks, and the
helpers that read and write Soroban contracts.

## Entry points

| Import                         | What                                                                                              | For                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------- |
| `@ambit-xyz/stellar`           | `stellarChain`, `stellar` (the adapter), `compile`, `stellarConfig`, `keypairSigner`, their types | every package and app            |
| `@ambit-xyz/stellar/low-level` | RPC, account, policy and signing helpers whose signatures use SDK types                           | `scripts/` and this package only |

The main entry keeps SDK types out of its signatures, so callers work with plain data.

## Network config

`stellarConfig(entry)` checks one `stellar:*` entry of `config/networks.json`, as `networkEntry`
from `@ambit-xyz/core` returns it: URLs, WASM hashes, contract addresses and the asset list. An
unknown field is an error.

```ts
import { networkEntry } from "@ambit-xyz/core";
import { stellarConfig } from "@ambit-xyz/stellar";

const config = stellarConfig(networkEntry(JSON.parse(text), "stellar:testnet"));
config.assets; // [{ symbol: "USDC", contract: "CBIELTK…", decimals: 7 }]
```

## Adapter

`stellar({ network, config, rpcUrl? })` returns the `ChainAdapter` from `@ambit-xyz/core` for one
`stellar:` network. It reads on its own; it writes only with an owner signer the caller passes.

```ts
import { stellar, stellarConfig } from "@ambit-xyz/stellar";

const adapter = stellar({ network: "stellar:testnet", config });
await adapter.findMandate("C…", hash); // the rule that holds this mandate hash, or null
await adapter.listMandates("C…"); // every Ambit mandate on the account, as OnChainMandate
await adapter.readMandate("C…", "1"); // one rule, or null if removed or not a mandate
await adapter.currentPosition(); // { position: <latest ledger>, time: <its close time> }
adapter.refusalReason("C…", [{ source: ambitPolicy, code: 9006 }]);
// { reason: "payeeNotAllowed", errors: [{ source: ambitPolicy, code: 9006 }] }

const owner = keypairSigner(secret); // or any OwnerSigner
await adapter.createAccount(owner); // { account, txHashes }: the stock account, owner as its signer
const at = await adapter.currentPosition();
const compiled = adapter.compile(mandate, at); // { ok, compiled } or { ok: false, errors }
await adapter.installMandate(compiled.compiled, owner); // { ruleRef, txHashes }
await adapter.revokeMandate("C…", ruleRef, owner); // { txHashes }
```

- Before reading, it checks that the account runs the account build in `config`, on every call,
  and throws `UnsupportedAccount` if not.
- A mandate on an asset `config` does not list throws `UnsupportedAsset`, from `listMandates` as
  well: without the asset's decimals its amounts cannot be read. `findMandate` reads only the
  rules' policies and mandate hashes, so it still finds such a rule, which can then be revoked.
- `refusalReason(account, errors)` reads each code by the contract that raised it: the paying
  account, the network's `ambit-policy`, its spending limit, or the Stellar Asset Contract of a
  listed asset (`10` `insufficientBalance`, `13` and `6` `payeeCannotReceive`, `11`
  `assetFrozen`; a payee whose account does not exist also gets `13`). A host `crypto` error is
  `badSignature`: only the verifier's signature check raises one. The first error it knows names
  the reason and is returned with it; otherwise the reason is `unknown` and every error is
  returned, so `explainRefusal` from `@ambit-xyz/core` can still say what the chain raised. A code from
  any other contract, an old `ambit-policy` included, is not read: two contracts can use the same
  numbers.
- The errors come from `chainErrors` in `low-level`, which keeps contract codes and host errors
  (`{ source, code, host }`) from the diagnostic events of a simulation, or of a transaction that
  failed on the ledger.
- `stellarProfile` is what a mandate's fields look like on Stellar, for `validateMandate`:
  `stellar:testnet` and `stellar:pubnet`, `pubnet` as the pilot network, amounts up to
  `i128::MAX`, C-addresses for the account and the asset contract, an ed25519 G-address for the
  agent, G- or C-addresses for payees. `compile` uses it.
- `stellarChain` is the `ChainModule` for apps that pick a chain by namespace: it carries
  `stellarProfile`, builds the adapter from a config entry and an owner signer from a secret key, makes a new agent key
  (`generateAgentKey`, from the platform's secure random source) and names the Stellar CLI command
  that prints a secret from its key store (`keyStore`: `stellar keys show <name>`). The package
  runs no command itself: the app does.
- One RPC server per adapter, from `rpcServer` in `low-level` (HTTPS only), serves its reads and
  writes.
- A rule is a mandate only if it lists the network's `ambit-policy`. Without the spending limit it
  reads as `installState: "incomplete"` with `period: null`.
- `period` holds the spending limit's whole history as `{ amount, position }` (positions are
  ledgers), mapped by `toPeriod` in `window.ts`, and `maxPayments` 815, the most the spending
  limit keeps (`3224`, `periodHistoryFull`, beyond). The adapter does not compute the window: the
  history can hold entries that have left it, and the policy's cached total keeps their amounts
  until the next payment. `periodWindow` in `@ambit-xyz/core` computes it at the position a payment
  will run at, as the chain does: a payment at ledger L sees the entries with `ledger > L - period`.
- Writes are signed by the owner on the Default rule, and the owner's account is the source that
  pays the fees. `invoke` in `low-level` simulates the call to learn which authorizations it
  needs, and signs only if the simulation asks for exactly one: the account's, for exactly the
  call being sent (same contract, function and arguments, no call under it). Anything else is
  refused before signing, and nothing is sent. The RPC's simulation is not trusted to choose what
  is signed: a signed entry for the account is valid in any transaction until it expires (60
  ledgers here), and the transaction signature approves every entry with the source account's
  credentials.
- `installMandate` sends the two calls below, each once: a call that fails is never sent again.
  Before signing anything it checks that the compiled mandate is for this network and names this
  config's `ambit-policy`, spending limit and ed25519 verifier and a listed asset, so one compiled
  elsewhere or with an older config cannot install a rule that `listMandates` does not see. The
  ledger and period values are not compared. It refuses up front if a rule with the mandate's name
  is already on the account. When a call's outcome is unknown (the RPC did not answer, or the
  network took the transaction and gave no result), it waits until the call can no longer land
  (the transaction timeout, 120 s, plus 10 s) and reads the chain. A rule left without its
  spending limit, because `add_policy` failed or because `add_context_rule` landed late, is
  removed again. It never returns unless both calls are on the chain: otherwise it throws
  `MandateInstallError`. `rolledBack` is true only when nothing the install sent is left; false when
  a rule without its spending limit is, or may be, on the chain, and the message names the rule to
  revoke.
- A removal, by `revokeMandate` or after a failed install, is retried on a temporary failure (RPC
  timeout, expired transaction, bad sequence, fee too low), at most 3 times, and the chain is read
  before each retry, so a removal that landed but timed out is not sent twice.
- `revokeMandate` removes only a rule that lists the network's `ambit-policy`, so never the
  Default rule: without it nobody could manage the account again.
- Rule IDs only grow and the account has no call that lists rules, so `listMandates` reads the
  account's `NextId` and `Count` from its instance storage and tries every ID until it has seen
  `Count` rules. It reads up to 8 IDs at a time, never more than rules are left to find, so no ID
  past the last rule is read, then the mandates' policies 8 rules at a time. `findMandate` reads
  the rules the same way, then the `ambit-policy` configs 8 at a time until a batch holds the
  mandate.

## Compile a mandate

`compile` validates a mandate for a `stellar:` network and turns it into the parameters of the
two owner calls that install it on the smart account:

1. `add_context_rule(rule.contextType, rule.name, rule.validUntil, rule.signers, { [rule.policies[0]]: ambitPolicyParams })`
2. `add_policy(ruleId, spendingLimitPolicy, spendingLimitParams)`, where `ruleId` is what call 1
   returned.

`ambit-policy` is installed with the rule and the spending limit is added after it, so
`ambit-policy` runs first.

```ts
import { compile } from "@ambit-xyz/stellar";

// `config` from stellarConfig, above.
const result = compile(JSON.parse(text), {
  network: "stellar:testnet",
  now: ledger.closeTime, // the time of `currentLedger`
  currentLedger: ledger.sequence,
  assets: config.assets,
  ed25519Verifier: config.verifiers.ed25519,
  ambitPolicy: config.policies.ambitPolicy,
  spendingLimit: config.policies.spendingLimit,
});
if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
const { rule, ambitPolicyParams, spendingLimitPolicy, spendingLimitParams } = result.compiled;
```

| Mandate                                         | Output                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `asset.contract`                                | `rule.contextType`: `CallContract(asset.contract)`                                       |
| `agent.signer.publicKey`                        | `rule.signers`: `External(ed25519Verifier, 32-byte public key)`                          |
| `validUntil`                                    | `rule.validUntil`: `currentLedger + ceil((validUntil - now) / 5 s)`                      |
| mandate hash                                    | `rule.name`: `ambit:` + first 8 hex characters (14 bytes, limit 20)                      |
| mandate hash, `maxPerPayment`, `payees`         | `ambitPolicyParams`, amounts in the asset's base units (`bigint`)                        |
| `maxPerPeriod`, `period`                        | `spendingLimitParams`, period `1h` 720, `1d` 17,280, `7d` 120,960, `30d` 518,400 ledgers |
| `network`, `account`, mandate hash              | `network`, `account`, `mandateHash`: what the install checks and signs for               |
| `id`, `description`, `agent.label`, `validFrom` | not on-chain                                                                             |

The output is plain data (`bigint`, `Uint8Array`, strings), not XDR, so it can be shown to the
owner before signing and pinned by test vectors. Encoding it for a transaction is a separate step.

`compile` is pure: it reads no clock, network or file, and the same input and context give the
same output. Pass `now` and `currentLedger` read together. Ledger close time is about 5 seconds
but not fixed, so `rule.validUntil` and the period are approximate, and rounding up can add one
ledger past the written end date. An invalid context (negative ledger, a G-address where a
contract is expected) throws.

Expected hashes and outputs for the valid fixtures: `tests/fixtures/mandates/hash-vectors.json` and
`compile-vectors.json`, written by `scripts/compile-vectors.py`, outside this code.

## Testnet tests

```sh
pnpm test:testnet
```

In `test/`. Not part of `pnpm test`, which stays offline. Every run uses fresh keys and a fresh account.

- `account.testnet.test.ts`: deploys an account, checks its WASM hash and the Default rule.
- `owner.testnet.test.ts`: the owner's flow through the adapter: installs a mandate signed and
  paid by the owner, refuses it a second time, lets the agent pay, refuses to remove the Default
  rule, revokes the mandate and sees the agent refused (`ruleNotFound`) with no funds moved.
- `owner.testnet.test.ts` also compares the pre-check with real payments: an amount above the
  cap and an unlisted payee are refused for the reason it gave, an allowed payment goes through,
  and `remaining` drops by its amount.
- `adapter.testnet.test.ts`: installs a mandate on a new account, lists it with its values, then
  reads it as incomplete after `remove_policy` and as gone after `remove_context_rule`.
- `policy.testnet.test.ts`: checks the `ambit-policy` deployment in `config/networks.json`. It
  installs the policy on a new account next to the stock spending limit, then sends real
  payments: one inside the mandate goes through, a wrong payee, an amount above the cap and an
  `approve` are refused with the Ambit error code. The asset is a token the test issues, so no
  USDC is needed.

## Pre-check parity

`test/parity.test.ts` runs every row of `tests/fixtures/checks.json` through the adapter's
`toPeriod` and the core pre-check at the payment's ledger, and maps each row's chain code back to a reason with
`refusalReason`. `contracts/stellar/ambit-policy/tests/parity.rs` runs the same rows against the stock
account, `ambit-policy` and the stock spending limit. A row is a mandate, the payments made before,
and one payment; it gives the pre-check's answer and `remaining`, and the code the chain ends with.

A payment to an address with no trustline for the asset fails in the token during simulation,
before the account checks it, so the chain then reports a token error rather than `9006`. The
pre-check refuses such a payee first.

A refused payment fails simulation with `Error(Auth, InvalidAction)`. The policy's code
(for example `9006`) is in the simulation's diagnostic events, read by `chainErrors` with the
contract that raised it.
