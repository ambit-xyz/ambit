# @ambit/core

Shared types, the `ChainAdapter` interface and the network config reader. No chain SDK and no
file or network access, so it runs in the browser and in Node. A chain package implements the
interface; the CLI, SDK and dashboard only talk to it through these types.

| Export                                            | What it is                                                                                               |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ChainId`, `parseChainId(id)`                     | A CAIP-2 chain ID such as `stellar:testnet`, split into namespace and reference                          |
| `networkEntry(all, chain)`                        | One network's entry of the parsed `config/networks.json`                                                 |
| `networkAssets(entry)`                            | The assets a network supports, in the form the mandate validator takes                                   |
| `required(value, field, chain)`                   | The value, or an error naming the field that is not set in the config                                    |
| `ChainAdapter`, `ChainPosition`, `ContractError`  | What a chain package implements: current position, compile, install, revoke, read mandates, map refusals |
| `ChainModule`, `chainModuleFor(modules, network)` | One object per chain package; an app picks one by the network's namespace                                |
| `OwnerSigner`                                     | Signs for the owner, asynchronously; the key stays with the caller                                       |
| `OnChainMandate`, `InstallState`                  | A mandate as the chain enforces it, in plain types                                                       |
| `Period`, `periodWindow(period, position)`        | The period cap with every payment the chain holds; the window a payment at a position sees               |
| `RefusalReason`                                   | Why the chain refused a payment                                                                          |
| `preCheck`, `explainCheck`, `Remaining`           | Would the chain accept a payment, why not, and what is left; one plain sentence for it                   |
| `UnsupportedAccount`, `UnsupportedAsset`          | Errors an adapter throws for account code or an asset it cannot read                                     |
| `InstallResult`, `MandateInstallError`            | What an install left on the chain; the error when it could not install the whole mandate                 |

The caller reads `config/networks.json` and passes its parsed content, so the same code works in
a bundled web app and in a Node program:

```ts
import { networkAssets, networkEntry } from "@ambit/core";

const entry = networkEntry(JSON.parse(text), "stellar:testnet");
const assets = networkAssets(entry); // [{ symbol: "USDC", contract: "C…", decimals: 7 }]
```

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

Every answer carries `remaining`: `{ perPayment, period, periodResetsAtLedger }` in base units, all
zero when the mandate allows nothing (missing, ended, incomplete). It is stricter than the chain in
two places, `incomplete` and `hashMismatch`. It explains refusals and saves fees; it is never the
security boundary.

`tests/fixtures/checks.json` pins which payment passes: `@ambit/stellar` runs every row through
`preCheck`, and the Rust tests run the same rows against the real account and policies.
