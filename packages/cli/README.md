# @ambit/cli

The `ambit` command. An owner writes a mandate JSON, then installs, shows, revokes and exports it
from a terminal.

```sh
pnpm build
pnpm ambit mandate create mandate.json --owner alice
pnpm ambit mandate show mandates/research-agent-dec.json
pnpm ambit mandate revoke mandates/research-agent-dec.json --owner alice
pnpm ambit mandate export mandates/research-agent-dec.json --ap2
```

## Commands

| Command                                                              | What it does                                                                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `mandate create <file> [--out <path>]`                               | Validates and compiles the mandate, shows it in words, asks, installs it signed by the owner, then copies the file to `--out`         |
| `mandate show <file>`                                                | Finds the rule that holds the file's hash and shows it as the chain enforces it: caps, amount spent in the window, end, install state |
| `mandate show --network <id> --account <address> --rule <id>`        | Shows one rule without the file. With a file as well, compares their hashes                                                           |
| `mandate revoke <file>`                                              | Finds the rule by the file's hash and removes it, signed by the owner                                                                 |
| `mandate revoke --network <id> --account <address> --rule <id>`      | Removes a rule without the file, so a lost file never blocks the emergency stop                                                       |
| `check [file] --to <address> --amount <amount> [--asset <contract>]` | Says whether the agent's payment would pass, why not, and what is left. Signs and sends nothing. Exits 1 if it would be refused       |
| `mandate export <file> --ap2 [--out <path>]`                         | Writes the mandate in the shape of an AP2 Intent Mandate. A field mapping, not a signed AP2 credential. No chain access               |

Every command takes `--network <id>` (a CAIP-2 ID, by default the mandate's own `network`),
`--config <path>` (by default the repo's `config/networks.json`) and `--rpc-url <url>`.

## The owner key

`create` and `revoke` are signed by the owner, and the owner's account pays the network fees.

- `--owner <name>`: a named identity in the chain's key store. On Stellar, an identity of
  `stellar keys`, read with `stellar keys show <name>`.
- `--owner-file <path>`: a file that holds the secret key. A warning is printed if other users of
  the machine can read it.

There is no environment variable for the key: it would leak through shell history and process
listings. The key is used only to sign and is never printed or written.

## Before signing

- `create` refuses a mandate that does not validate, one that is already installed, and a second
  active mandate for the same agent key on the same asset (`duplicateAgent`). A mandate that has
  ended does not count; one that is missing its period cap does.
- `create` refuses before signing if `--out` (by default `./mandates/<id>.json`) already holds
  another file, so the copy can always be written after the install.
- A `validFrom` in the future is shown as a warning: the chain does not check the start date, so
  the agent can pay as soon as the mandate is installed.
- Both commands show what will be signed, then ask. `--yes` / `-y` skips the question. Without a
  terminal to ask on, they refuse unless `--yes` is given.
- `revoke` refuses a rule that is not a mandate, so it never removes the rule the owner manages the
  account with, and refuses a `--rule` whose mandate does not match the file given with it.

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

## Chains

The CLI talks to a chain only through `ChainAdapter` from `@ambit/core`. It keeps one
`ChainModule` per chain package (`[stellarChain]`) and picks it by the network's namespace, so a
new chain adds one entry to that list and, if it has a key store, one identity reader.

## Tests

`test/cli.test.ts` runs every command against a fake chain module that uses the real Stellar
compiler and records the writes. `check` answers with the core pre-check for the ledger after the
last closed one, so a mandate ending on that ledger already reads as ended. The install, retry and rollback logic is tested in
`@ambit/stellar`, on testnet as well.
