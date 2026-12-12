# @ambit-xyz/core

Shared types, the `ChainAdapter` and `ChainModule` interfaces, helpers for the parsed network
config, the payment pre-check and the owner's flows (create, show, list, check, revoke, prune). No
chain SDK and no file or network access of its own, so it runs in the browser and in Node: the
caller reads the config file and hands in the chain package's adapter, which the owner flows read
and write through. A chain package implements the interfaces; the CLI, SDK and dashboard only
talk to it through these types.

| Export                                            | What it is                                                                                                                                                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ChainId`, `parseChainId(id)`                     | A CAIP-2 chain ID such as `stellar:testnet`, split into namespace and reference                                                                                                                                  |
| `networkEntry(all, chain)`                        | One network's entry of the parsed `config/networks.json`                                                                                                                                                         |
| `networkAssets(entry)`                            | The assets a network supports, in the form the mandate validator takes                                                                                                                                           |
| `required(value, field, chain)`                   | The value, or an error naming the field that is not set in the config                                                                                                                                            |
| `NETWORKS_FILE`, `isObject(v)`                    | The config file's name for error messages; the plain-object test the config parsers share                                                                                                                        |
| `ChainAdapter`, `ChainPosition`, `ChainError`     | What a chain package implements: current position, compile, install, revoke, read mandates, map refusals                                                                                                         |
| `ChainModule`, `chainModuleFor(modules, network)` | One object per chain package, picked by the network's namespace: gives the chain's mandate profile, makes the adapter, an owner signer from a secret and new agent keys, and names the chain's key-store command |
| `OwnerSigner`                                     | Signs for the owner, asynchronously; the key stays with the caller                                                                                                                                               |
| `OnChainMandate`, `InstallState`                  | A mandate as the chain enforces it, in plain types                                                                                                                                                               |
| `Period`, `periodWindow(period, position)`        | The period cap with every payment the chain holds; the window a payment at a position sees                                                                                                                       |
| `RefusalReason`, `Refusal`, `explainRefusal`      | Why the chain refused a payment, with the errors behind it; one plain sentence, raw errors if unknown                                                                                                            |
| `preCheck`, `explainCheck`, `Remaining`           | Would the chain accept a payment, why not, and what is left; one plain sentence for it                                                                                                                           |
| `isExpiredAt(m, position)`                        | Whether a mandate has ended for a payment at a position; the end position itself is still valid                                                                                                                  |
| `findDuplicateAgent(mandates, agent, asset, pos)` | A mandate that still lets the agent pay in the asset, which blocks installing another                                                                                                                            |
| `UnsupportedAccount`, `UnsupportedAsset`          | Errors an adapter throws for account code or an asset it cannot read                                                                                                                                             |
| `InstallResult`, `MandateInstallError`            | What an install left on the chain; the error when it could not install the whole mandate                                                                                                                         |

The caller reads `config/networks.json` and passes its parsed content, so the same code works in
a bundled web app and in a Node program:

```ts
import { networkAssets, networkEntry } from "@ambit-xyz/core";

const entry = networkEntry(JSON.parse(text), "stellar:testnet");
const assets = networkAssets(entry); // [{ symbol: "USDC", contract: "C…", decimals: 7 }]
```

## Owner flows

What an app does for the owner, written once for the CLI and the dashboard. Each flow takes the
adapter of the network's chain package. A flow that writes comes in two steps: `prepare…` reads
the chain and checks, signs nothing and returns a plan for the app to show; the second step
carries the plan out with the owner's signer, once the owner has agreed. Reading files and keys,
asking the owner and printing stay in the app.

| Flow                                          | What it does                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `createAccount(adapter, owner)`               | A new account managed only by the owner, who signs and pays; it starts with no mandate and no funds                                         |
| `prepareCreate(adapter, mandate)`             | Compiles at the current position, reads the account's mandates once: `invalid`, `alreadyInstalled`, `duplicateAgent`, or a plan to install  |
| `installPlan(plan, owner)`                    | Installs the plan; a failure throws `MandateInstallError`, which says whether anything is left on the chain                                 |
| `findOnChain(adapter, query, { unreadable })` | The mandate a rule ID or a file's hash names, whether it has expired at the next position, or why it cannot be read                         |
| `checkOnChain(adapter, query, payment)`       | `findOnChain`, then the pre-check at the next position, with one sentence; `badAmount` for an amount the asset cannot hold                  |
| `accountMandates(adapter, account)`           | Every mandate on the account, or only the expired ones, and which of them `prune` removes                                                   |
| `prepareRevoke(adapter, query)`               | The rule to remove: `notFound`, `otherMandate` (the rule holds another mandate than the file), or a plan; finds a rule on an unlisted asset |
| `revokePlan(plan, owner)`                     | Removes the planned rule                                                                                                                    |
| `preparePrune(adapter, account)`              | The mandates that have expired at the next position or miss their period cap                                                                |
| `prunePlan(plan, owner, onEach)`              | Removes each, one transaction each; a removal that fails does not stop the others                                                           |

A payment or install made now runs at `nextPosition(at)`, the one after the last closed ledger, so
a mandate ending on that ledger already counts as ended (`isPrunable`, `findDuplicateAgent`).

## Pre-check

`preCheck({ mandate, payment, position, localHash? })` answers, without reading anything, whether
the chain would accept a payment by the agent. The caller reads the mandate with the adapter and
passes the position the payment will run at, the one after the last closed ledger. The checks run
in the chain's order and the first failure wins:

1. `ruleNotFound` (no mandate), `networkMismatch`, `assetMismatch`
2. `expired` (the end position itself is still valid), `incomplete` (no period cap)
3. `hashMismatch` (the agent's mandate file is not the one on the chain)
4. `payeeNotAllowed`, `amountNotPositive`, `amountAboveCap`
5. `periodCapReached`, `periodHistoryFull` (the chain keeps a limited number of payments per window)

The period window is computed from the mandate's `period.history` at that position, the way the
chain computes it when the payment runs (`periodWindow`: the entries after `position - length`).
The chain drops old entries only when a payment runs, so its running total is not used.

Every answer carries `remaining`: `{ perPayment, period, periodResetsAt }`. The amounts are in
base units; `periodResetsAt` is the position, in the period's unit, at which the oldest payment in
the window leaves it, or null when the window is empty. When the mandate allows nothing (missing,
ended, incomplete) both amounts are zero and `periodResetsAt` is null. It is stricter than the chain in
two places, `incomplete` and `hashMismatch`. It explains refusals and saves fees; it is never the
security boundary.

`tests/fixtures/checks.json` pins which payment passes: `@ambit-xyz/stellar` runs every row through
`preCheck`, and the Rust tests run the same rows against the real account and policies.
