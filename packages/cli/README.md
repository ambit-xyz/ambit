# @ambit-xyz/cli

The `ambit` command. An owner makes the agent's key, writes a mandate JSON, then installs, shows,
lists, revokes and exports mandates from a terminal.

```sh
npm install -g @ambit-xyz/cli@next
ambit account create --network stellar:testnet --owner alice
ambit agent keygen --network stellar:testnet --out keys/research-agent
ambit mandate create mandate.json --owner alice
ambit mandate show mandates/research-agent-dec.json
ambit mandate list mandates/research-agent-dec.json
ambit check mandates/research-agent-dec.json --to G… --amount 12.5
ambit mandate revoke mandates/research-agent-dec.json --owner alice
ambit mandate prune mandates/research-agent-dec.json --owner alice
ambit mandate export mandates/research-agent-dec.json --ap2
```

Node 22.12 or later. Release candidates are published under the `next` tag. `--owner` reads a
key from `stellar keys`, so it needs the [Stellar CLI](https://developers.stellar.org/docs/tools/cli);
`--owner-file` does not. From a clone of this repository, run `pnpm build` and then
`pnpm ambit <command>` instead.

## Commands

| Command                                                              | What it does                                                                                                                                                                                 |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account create --network <id>`                                      | Creates a smart account whose only signer for managing mandates is the owner, who signs and pays the fee, after one question. It starts with no mandate and no funds                         |
| `agent keygen --network <id> --out <path>`                           | Makes a new agent key. Writes the secret to `--out`, a new file only your user can read, and prints the public key as the mandate's `signer` field                                           |
| `mandate create <file> [--out <path>]`                               | Validates and compiles the mandate, shows it in words, asks, installs it signed by the owner, then copies the file to `--out`                                                                |
| `mandate show <file>`                                                | Finds the rule that holds the file's hash and shows it as the chain enforces it: caps, amount spent in the window, end, install state                                                        |
| `mandate show --network <id> --account <address> --rule <id>`        | Shows one rule without the file. With a file as well, compares their hashes                                                                                                                  |
| `mandate list [file] [--account <address>] [--expired]`              | Lists the account's mandates as the chain holds them, one line each: rule, state (`active`, `expired`, `incomplete`), asset, end, agent, hash. `--expired`: only the expired ones            |
| `mandate revoke <file>`                                              | Finds the rule by the file's hash and removes it, signed by the owner                                                                                                                        |
| `mandate revoke --network <id> --account <address> --rule <id>`      | Removes a rule without the file, so a lost file never blocks the emergency stop                                                                                                              |
| `mandate prune [file] [--account <address>]`                         | Removes every mandate of the account that has expired or is missing its period cap, signed by the owner, after one question. One transaction each; a failed removal does not stop the others |
| `check [file] --to <address> --amount <amount> [--asset <contract>]` | Says whether the agent's payment would pass, why not, and what is left. Signs and sends nothing. Exits 1 if it would be refused                                                              |
| `mandate export <file> --ap2 [--out <path>]`                         | Writes the mandate in the shape of an AP2 Intent Mandate. A field mapping, not a signed AP2 credential. No chain access                                                                      |

`list` and `prune` take the account from `--account`, or from a mandate file.

Every command but `agent keygen` takes `--network <id>` (a CAIP-2 ID, by default the mandate's own
`network`), `--config <path>` (by default the `networks.json` the CLI was released with: a copy of
`config/networks.json` taken when the package is packed, or that file itself when the CLI runs
from the repository; never a file in the current folder) and `--rpc-url <url>`. `agent keygen` reads no config: it
needs only `--network` and `--out`.

## The owner key

`account create`, `mandate create`, `revoke` and `prune` are signed by the owner, and the owner's account pays the network
fees.

- `--owner <name>`: a named identity in the chain's key store. On Stellar, an identity of
  `stellar keys`, read with `stellar keys show <name>`. The chain package names the command; the
  CLI runs it.
- `--owner-file <path>`: a file that holds the secret key. A warning is printed if other users of
  the machine can read it.

There is no environment variable for the key: it would leak through shell history and process
listings. The key is used only to sign and is never printed or written.

## The agent key

`agent keygen` makes a key for the agent with the network's chain package: on Stellar, an ed25519
key from the platform's secure random source. The secret is written to `--out`, which must not
exist yet, readable only by your user (not on Windows, where the file takes the folder's
permissions), and is never printed. The public key is printed with the `signer` field to put in the
mandate. Ambit keeps no copy: the file is for the agent.

## Before signing

- `create` refuses a mandate that does not validate, one that is already installed, and a second
  active mandate for the same agent key on the same asset (`duplicateAgent`). A mandate that has
  ended does not count; one that is missing its period cap does.
- `create` refuses before signing if `--out` (by default `./mandates/<id>.json`) already holds
  another file, so the copy can always be written after the install.
- A `validFrom` in the future is shown as a warning: the chain does not check the start date, so
  the agent can pay as soon as the mandate is installed.
- Each shows what will be signed, then asks. `--yes` / `-y` skips the question. Without a
  terminal to ask on, they refuse unless `--yes` is given.
- `revoke` refuses a rule that is not a mandate, so it never removes the rule the owner manages the
  account with, and refuses a `--rule` whose mandate does not match the file given with it.
  `prune` only ever removes mandates, for the same reason.

## When an install fails

An install is two transactions: the rule with `ambit-policy`, then the spending limit that holds
the period cap. Neither is sent twice. A rule left without its spending limit would let its agent
pay with no period cap, so it is removed again, and the error is followed by `Nothing this install
sent is left on the chain.` If that removal fails too, the CLI prints a warning that the rule may be
on the chain without its period cap, and the command that removes it: `mandate revoke` with the
rule when it is known, `mandate list` and `mandate prune` when it is not.

## Expired mandates

An expired mandate stops its agent, but its rule stays on the account until the owner removes it.
`show` says so and gives the `revoke` and `prune` commands, `list --expired` shows only the expired
mandates, and `prune` removes them along with any mandate left without its period cap.

## Assets the config no longer lists

A mandate's rule stays on the chain if its asset is later removed from the network config, and
its agent may still be able to pay with it. Its amounts cannot be read without the asset's
decimals, so:

- `revoke <file>` still finds the rule by the file's hash and removes it. So does
  `revoke --account --rule`.
- `show` and `check` say which rule and asset it is, that the agent may still pay with it, and
  give the `revoke` command.
- `create` refuses, before signing, while any rule on the account is on an unlisted asset: it
  cannot check that rule for `duplicateAgent`. The error names the rule and how to revoke it.
- `list` and `prune` stop with the same error: the account's mandates cannot be read in full.

## Chains

The CLI talks to a chain only through `ChainAdapter` and `ChainModule` from `@ambit-xyz/core`. It keeps
one `ChainModule` per chain package (`[stellarChain]`) and picks it by the network's namespace, so
a new chain adds one entry to that list. It builds the adapter and hands it to the owner flows of
`@ambit-xyz/core` (`createAccount`, `prepareCreate`, `prepareRevoke`, `preparePrune`, `findOnChain`, `checkOnChain`,
`accountMandates`), which hold every check. The CLI itself reads files and keys, prints the plan,
asks, and prints the result. The module also makes agent keys (`generateAgentKey`) and
names its key store's command (`keyStore`) for `--owner <name>`: the CLI runs that command, so a
chain package needs no Node API.

## Tests

`test/cli.test.ts` runs every command against a fake chain module that uses the real Stellar
compiler and records the writes and the reads of mandates. `check` answers with the core pre-check for the
ledger after the last closed one, so a mandate ending on that ledger already reads as ended. The
install sequence, its cleanup and the removal retries are tested in `@ambit-xyz/stellar`, where the
owner's install and revoke also run on testnet. `tests/e2e` runs the built CLI on testnet: keygen,
create, check, list, prune and revoke.
