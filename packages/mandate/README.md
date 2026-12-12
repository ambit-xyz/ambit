# @ambit-xyz/mandate

The `ambit-mandate/0` format: JSON Schema, validator, error codes and hash. No network
or file code, runs in the browser and in Node. The format does not depend on a chain and this package names none: what an
address or an amount looks like on a given chain comes from a chain profile (`ChainProfile`),
which each chain package provides and the caller passes to the validator. The compiler that turns
a mandate into what a chain installs is in that chain's package too: `stellarProfile` and
`compile` in `@ambit-xyz/stellar` for Stellar.

## Example

```json
{
  "version": "ambit-mandate/0",
  "id": "research-agent-dec",
  "network": "stellar:testnet",
  "account": "CAWPGCR6NZXBN6HZ6A437EUGKWMEBC576SQFL2I666NUZWK2RCG53X7V",
  "agent": {
    "label": "research-agent",
    "signer": {
      "type": "ed25519",
      "publicKey": "GAKD5Q6X55VDJYQZU46GXUPLGCY6NMDPWU26TZNH5EZEXMYILDCX2ELL"
    }
  },
  "asset": {
    "symbol": "USDC",
    "contract": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  },
  "limits": { "maxPerPayment": "20", "maxPerPeriod": "100", "period": "1d" },
  "payees": [
    "GCIH3MURWFMXVT6IDMJLGMJETA5C7YRFIJ6ETUJL372UCJAVU35VN7RI",
    "GCLU2QIYYIZU5RBKCF474MWUAOH76HRUOZM7JSXOMKV7O7YDDFPOXLZD"
  ],
  "validFrom": "2026-11-20T00:00:00Z",
  "validUntil": "2026-12-31T23:59:59Z",
  "description": "Pay for market data APIs used by the research agent"
}
```

The agent may pay the two payees in USDC, at most 20 per payment and 100 per day, until the end
of December. More examples: `tests/fixtures/mandates/valid/`.

## Rules

- `network` is a CAIP-2 chain ID, such as `stellar:testnet` or `stellar:pubnet`. The profile
  passed in must serve it (`profileCovers`: its namespace and one of its references), or it is
  `chainNotSupported`.
- `asset` must be one of the assets the network supports, passed in as `assets` from the network
  config (`assetNotSupported`), with that asset's contract (`assetContractMismatch`). No asset is
  built in.
- Amounts are decimal strings, never JSON numbers, with at most the asset's decimals and at most
  the profile's largest amount. Stellar: at most `i128::MAX` base units.
- Addresses are checked by the profile (`isAccount`, `isAsset`, `isSigner`, `isPayee`). Stellar
  (`stellarProfile`, with the Stellar SDK's `StrKey`):
  `account` and `asset.contract` are C-addresses, the agent key is an ed25519 G-address.
- Unknown fields are an error, so a typo cannot silently drop a limit.
- `payees`: 1 to 20 unique addresses, not the account itself. Stellar: G- or C-addresses.
- `validUntil` is after now and after `validFrom`, and at most 366 days ahead. One date error is
  reported: a `validFrom` after `validUntil` is `endBeforeStart` even when `validUntil` has also
  passed.
- On a profile's pilot networks (Stellar: `stellar:pubnet`), `maxPerPeriod` is at most the
  asset's `pilotCap`. An asset without a `pilotCap` is not allowed there.

## Usage

```ts
import { validateMandate } from "@ambit-xyz/mandate";
import { stellarProfile } from "@ambit-xyz/stellar";

const result = validateMandate(JSON.parse(text), {
  network: "stellar:testnet",
  // From the network config: every asset the network supports.
  assets: [{ symbol: "USDC", contract: "CBIELTK…", decimals: 7, pilotCap: "100" }],
  now: new Date(),
  // The formats of the network's chain, from its chain package.
  profile: stellarProfile,
});
if (!result.ok) {
  for (const e of result.errors) console.log(e.code, e.path, e.message);
}
```

## Hash

```ts
import { mandateHash, mandateHashBytes } from "@ambit-xyz/mandate";

mandateHash(mandate); // "57d1cc56c7cd0489a7ad98c4048efe4e7495218f58294582a7a1211b2f19c8b2"
```

`mandateHash = SHA-256(UTF-8(RFC 8785 canonical JSON))`. The canonical form sorts object keys and
removes whitespace, so key order and formatting do not change the hash. Every field is covered,
`description` included, so any change gives a new hash and therefore a new mandate. Array order
is kept: listing the same payees in another order gives another hash. Validate first, then hash.

The hash is what goes on-chain. Anyone holding the mandate JSON can re-hash it and compare.
Fixed vectors: `tests/fixtures/mandates/hash-vectors.json`.

## Error codes

| Code                    | Message                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `schema`                | Field `x` is missing or has the wrong type.                                                |
| `unknownField`          | Field `x` is not part of the mandate format.                                               |
| `invalidAddress`        | Field `x` is not a valid address for this network.                                         |
| `chainNotSupported`     | This network is not supported.                                                             |
| `networkMismatch`       | This mandate is for another network.                                                       |
| `amountNotPositive`     | Field `x` must be more than 0.                                                             |
| `amountTooLarge`        | Field `x` is larger than the contracts can hold.                                           |
| `perPaymentAbovePeriod` | The cap per payment is larger than the cap per period.                                     |
| `pilotCap`              | During the pilot a mandate can allow at most `cap` `asset` per period on the main network. |
| `assetNotSupported`     | This asset is not supported on this network.                                               |
| `assetContractMismatch` | This is not the contract of this asset on this network.                                    |
| `payeeIsAccount`        | The account cannot pay itself.                                                             |
| `tooManyPayees`         | At most 20 payees per mandate.                                                             |
| `expired`               | The end date is in the past.                                                               |
| `endBeforeStart`        | The end date is before the start date.                                                     |
| `tooFar`                | The end date is more than a year away.                                                     |
| `duplicateAgent`        | This agent already has an active mandate on this account. Revoke it first.                 |

`duplicateAgent` needs chain data, so this package defines it but does not produce it.
