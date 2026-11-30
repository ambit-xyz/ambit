# @ambit/mandate

The `ambit-mandate/0` format: JSON Schema, validator, error codes, hash and compiler. No network
or file code, runs in the browser and in Node. The format does not depend on a chain: what an
address or an amount looks like on a given chain comes from a chain profile. Stellar is the only
profile.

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

- `network` is a CAIP-2 chain ID: `stellar:testnet` or `stellar:pubnet`. Its namespace picks the
  chain profile. An unknown namespace or reference is `chainNotSupported`.
- `asset` must be one of the assets the network supports, passed in as `assets` from the network
  config (`assetNotSupported`), with that asset's contract (`assetContractMismatch`). No asset is
  built in.
- Amounts are decimal strings, never JSON numbers, with at most the asset's decimals and at most
  the profile's largest amount. Stellar: at most `i128::MAX` base units.
- Addresses are checked by the profile. Stellar: `account` and `asset.contract` are C-addresses,
  the agent key is an ed25519 G-address.
- Unknown fields are an error, so a typo cannot silently drop a limit.
- `payees`: 1 to 20 unique addresses, not the account itself. Stellar: G- or C-addresses.
- `validUntil` is after now and after `validFrom`, and at most 366 days ahead.
- On a profile's pilot networks (Stellar: `stellar:pubnet`), `maxPerPeriod` is at most the
  asset's `pilotCap`. An asset without a `pilotCap` is not allowed there.

## Usage

```ts
import { validateMandate } from "@ambit/mandate";

const result = validateMandate(JSON.parse(text), {
  network: "stellar:testnet",
  // From the network config: every asset the network supports.
  assets: [{ symbol: "USDC", contract: "CBIELTK…", decimals: 7, pilotCap: "100" }],
  now: new Date(),
});
if (!result.ok) {
  for (const e of result.errors) console.log(e.code, e.path, e.message);
}
```

## Hash

```ts
import { mandateHash, mandateHashBytes } from "@ambit/mandate";

mandateHash(mandate); // "57d1cc56c7cd0489a7ad98c4048efe4e7495218f58294582a7a1211b2f19c8b2"
```

`mandateHash = SHA-256(UTF-8(RFC 8785 canonical JSON))`. The canonical form sorts object keys and
removes whitespace, so key order and formatting do not change the hash. Every field is covered,
`description` included, so any change gives a new hash and therefore a new mandate. Array order
is kept: listing the same payees in another order gives another hash. Validate first, then hash.

The hash is what goes on-chain. Anyone holding the mandate JSON can re-hash it and compare.
Fixed vectors: `tests/fixtures/mandates/hash-vectors.json`.

## Compile

`compile` validates a mandate for a `stellar:` network and turns it into the parameters of the
two owner calls that install it on the smart account:

1. `add_context_rule(rule.contextType, rule.name, rule.validUntil, rule.signers, { [rule.policies[0]]: ambitPolicyParams })`
2. `add_policy(ruleId, spendingLimitPolicy, spendingLimitParams)`, where `ruleId` is what call 1
   returned.

`ambit-policy` is installed with the rule and the spending limit is added after it, so
`ambit-policy` runs first.

```ts
import { compile } from "@ambit/mandate";

const result = compile(JSON.parse(text), {
  network: "stellar:testnet",
  now: ledger.closeTime, // the time of `currentLedger`
  currentLedger: ledger.sequence,
  assets, // as for validateMandate. All addresses come from config/networks.json
  ed25519Verifier: config.testnet.verifiers.ed25519,
  ambitPolicy: config.testnet.policies.ambitPolicy,
  spendingLimit: config.testnet.policies.spendingLimit,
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
| `id`, `description`, `agent.label`, `validFrom` | not on-chain                                                                             |

The output is plain data (`bigint`, `Uint8Array`, strings), not XDR. Encoding it for a
transaction is left to the caller, so this package has no Stellar SDK dependency.

`compile` is pure: it reads no clock, network or file, and the same input and context give the
same output. Pass `now` and `currentLedger` read together. Ledger close time is about 5 seconds
but not fixed, so `rule.validUntil` and the period are approximate, and rounding up can add one
ledger past the written end date. An invalid context (negative ledger, a G-address where a
contract is expected) throws.

Expected hashes and outputs for the valid fixtures: `tests/fixtures/mandates/hash-vectors.json` and
`compile-vectors.json`, written by `scripts/compile-vectors.py`, outside this code.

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
