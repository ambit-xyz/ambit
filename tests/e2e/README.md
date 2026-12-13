# @ambit-xyz/e2e

The rule matrix on Stellar testnet. Every rule a mandate sets is tried with a payment it allows
and one it refuses. Each refusal is checked three ways:

1. The pre-check (`preCheck` from `@ambit-xyz/core`) gives the expected reason, where it can know it.
2. Simulation refuses the call, with the expected contract error and `refusalReason`.
3. The call is sent anyway, as a transaction that fails on the ledger. Its diagnostic events carry
   the same contract error, so the refusal came from the rule and not from a missing footprint
   entry. The balances (or allowance, or rules) it would have changed are read before and after.

```sh
stellar contract build   # ambit-policy from this checkout
pnpm build
pnpm test:e2e
```

## What a run deploys

`setup.ts` deploys every contract fresh, so a run never depends on an address already on
testnet:

- the stock OpenZeppelin account code, verifier and spending limit, from the WASM files in
  `contracts/stellar/ambit-policy/testdata`;
- ambit-policy, from `target/wasm32v1-none/release/ambit_policy.wasm`.

Only the passphrase, RPC and friendbot URLs come from `config/networks.json`. Each test file then
builds its own world (`world.ts`): a friendbot-funded owner, a smart account, a token the owner
issues, payees with trustlines, and a mandate installed through the adapter. The agent only
signs; a separate submitter account pays the fees, as a facilitator would.

## Cases

| File                       | Rule                                                                 | Refused with                                            |
| -------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| `payee.e2e.test.ts`        | Payee list. The stranger holds a trustline                           | 9006 `payeeNotAllowed`                                  |
| `amount.e2e.test.ts`       | Cap per payment: the cap passes, one base unit more                  | 9008 `amountAboveCap`                                   |
| `period.e2e.test.ts`       | Period cap, then paying again once the window passes                 | 3221 `periodCapReached`                                 |
| `quiet-period.e2e.test.ts` | After a quiet window: the pre-check and chain agree                  | (allowed)                                               |
| `expiry.e2e.test.ts`       | End date: a mandate valid for two minutes                            | 3002 `ruleNotApplicable`                                |
| `revoke.e2e.test.ts`       | Revoked by the owner through the adapter                             | 3000 `ruleNotFound`                                     |
| `functions.e2e.test.ts`    | `approve`, `burn`, `transfer_from` with an allowance                 | 9003 `functionNotAllowed`                               |
| `rules.e2e.test.ts`        | The agent adding, widening or removing rules                         | 3002 `ruleNotApplicable`                                |
| `asset.e2e.test.ts`        | A second token the account holds                                     | 3002 `ruleNotApplicable`                                |
| `signer.e2e.test.ts`       | An empty signer map; a signature by another key                      | 9011 `noSigner`; host `crypto` `badSignature`           |
| `token.e2e.test.ts`        | Balance too low; payee without trustline or account                  | asset 10 `insufficientBalance`; 13 `payeeCannotReceive` |
| `cli.e2e.test.ts`          | The built `ambit` binary: keygen, create, check, list, prune, revoke | (smoke run)                                             |

A refusal by the asset contract happens before the account is asked to authorize, and a signature
by another key never verifies, so those are checked in simulation only (`simulatedRefusal`).

The period tests shorten the compiled period to 20 ledgers (about 100 seconds) before install, so
a window can pass during the run. The mandate file still says `1h`.

## Sending a refused call

Simulation returns no footprint for a call it refuses, so `world.ts` builds one from the union of
three simulations: the call recorded without auth, the same call authorized by the owner on the
Default rule, and an allowed agent payment simulated right after install (it covers the rule and
policy entries, also once the rule has expired or been removed). The declared resource fee is
high; only what the transaction uses is charged.

## In CI

`.github/workflows/e2e.yml` runs on pushes to main, pull requests, nightly and by hand. It is not
a required check: testnet resets and RPC outages can fail it without a code change. The job
summary lists the contracts deployed and links every transaction, refused ones included.
