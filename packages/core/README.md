# @ambit/core

Shared types, the `ChainAdapter` interface and the network config reader. No chain SDK and no
file or network access, so it runs in the browser and in Node. A chain package implements the
interface; the CLI, SDK and dashboard only talk to it through these types.

| Export                                   | What it is                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| `ChainId`, `parseChainId(id)`            | A CAIP-2 chain ID such as `stellar:testnet`, split into namespace and reference |
| `networkEntry(all, chain)`               | One network's entry of the parsed `config/networks.json`                        |
| `networkAssets(entry)`                   | The assets a network supports, in the form the mandate validator takes          |
| `required(value, field, chain)`          | The value, or an error naming the field that is not set in the config           |
| `ChainAdapter`                           | What a chain package implements: compile, read mandates, map refusal codes      |
| `OnChainMandate`, `InstallState`         | A mandate as the chain enforces it, in plain types                              |
| `RefusalReason`                          | Why the chain refused a payment                                                 |
| `UnsupportedAccount`, `UnsupportedAsset` | Errors an adapter throws for account code or an asset it cannot read            |

The caller reads `config/networks.json` and passes its parsed content, so the same code works in
a bundled web app and in a Node program:

```ts
import { networkAssets, networkEntry } from "@ambit/core";

const entry = networkEntry(JSON.parse(text), "stellar:testnet");
const assets = networkAssets(entry); // [{ symbol: "USDC", contract: "C…", decimals: 7 }]
```
