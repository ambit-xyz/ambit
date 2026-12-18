# Scripts

Deploy and maintenance scripts. Not published. Addresses come from `config/networks.json`.

## Deploying, by chain

Every deploy command takes `--network <CAIP-2 chain ID>` and reads that network's entry in
`config/networks.json`. `--write` records what was deployed back into that entry. No script reads
a private key from the environment: keys stay in the chain's own CLI.

| Chain   | What            | Command               | Guide                                                |
| ------- | --------------- | --------------------- | ---------------------------------------------------- |
| Stellar | A smart account | `pnpm deploy:account` | [Deploy a smart account](#deploy-a-smart-account)    |
| Stellar | `ambit-policy`  | `pnpm deploy:policy`  | [Deploy ambit-policy](#deploy-ambit-policy)          |
| Solana  | `ambit-account` | `pnpm deploy:program` | [Deploy ambit-account](#deploy-ambit-account-solana) |

Not a deployment: `pnpm devnet:mandate` puts a test account and mandate on Solana devnet, see
[A mandate on devnet](#a-mandate-on-devnet-solana).

Scripts for one chain live in `src/<chain>/`, and code every chain uses in `src/shared/`. The
Stellar scripts predate this layout and are still at the top of `src/`.

## Deploy a smart account

```sh
pnpm deploy:account --network stellar:testnet --owner G... [--source <stellar keys identity>]
```

Deploys the stock OpenZeppelin account build (hash `accountWasmHash`) with one ed25519 owner
signer, registered as an External signer through the ed25519 verifier. The constructor creates
only the Default rule (id 0) with no policies and no expiry. Mandate rules are added later by the
owner.

- `--source` pays the fee. On testnet it can be left out: a throwaway key is created and funded by
  friendbot.
- The script prints the account address, the deploy tx hash, the WASM hash read back from the
  chain and the Default rule.
- The script never changes or removes the Default rule. An account without a valid Default rule
  cannot be managed again.

## Deploy ambit-policy

```sh
stellar contract build
pnpm deploy:policy --network stellar:testnet [--source <stellar keys identity>] [--write [--replace]]
```

Uploads `target/wasm32v1-none/release/ambit_policy.wasm` and creates a new instance of it, then
reads the WASM back from the chain and checks its hash.

- Every run is a new deployment with a new address. The contract cannot be upgraded, and mandates
  already installed keep the address they were created with.
- `--write` records the address in `policies.ambitPolicy` and the hash in `ambitPolicyWasmHash`
  in `config/networks.json`. If an address is already recorded, `--replace` is needed too.
- `--source` pays the fees. On testnet it can be left out, as for `deploy:account`.

## Deploy ambit-account (Solana)

```sh
pnpm deploy:program --dry-run --upgrade     # every check, nothing sent
pnpm deploy:program --upgrade --write       # replace the code on devnet and record it
```

Builds the program for the cluster (`cargo build-sbf --features <cluster> --arch v3` in
`contracts/solana`, because clusters no longer accept a deployment of an older SBF version),
deploys `target/deploy/ambit_account.so` with `solana program deploy`, then dumps the program from
the cluster and compares it with the binary. Needs the Solana CLI on the `PATH`.

The script builds the binary itself because the cluster's feature selects `AMBIT_SIGNER`, the key
that must sign every payment under a mandate. A build without a network feature, such as a plain
`anchor build`, carries a test key whose secret is public: it is for local tests and must never
be deployed. After a deployment `target/deploy` holds the cluster's build, so run `anchor build`
again before `cargo test`.

### Keys

Both keys are read from a folder outside the repository, named by `AMBIT_SECRET_DIR` (in the
environment or in `.env`, see `.env.example`). The Solana CLI's own keypair is never used.

```
$AMBIT_SECRET_DIR/                    chmod 700
  solana/
    <cluster>/                        the network's `cluster` in config/networks.json
      deployer.json                   chmod 600: pays the fees and is the upgrade authority
      ambit_account-keypair.json      chmod 600: its address is the program's address
      ambit-signer.json               chmod 600: its address is the cluster's `AMBIT_SIGNER`
```

The deploy script does not read `ambit-signer.json`. It is the key of the service that signs
payments next to the agent, kept here as its source copy. Only its public key is in the
repository: as `AMBIT_SIGNER` in the program's constants and as `ambitSigner` in
`config/networks.json`.

The script refuses a key file that other users can read. Keep an encrypted copy of the folder
somewhere else: without `deployer.json` the program on that cluster can no longer be upgraded,
and a folder that a cloud drive syncs is a copy of the keys in that cloud.

### Setting up the key folder

Once per cluster, on the machine that deploys. `<cluster>` is the network's `cluster` value in
`config/networks.json`: `devnet` today, and the value of the mainnet entry once there is one.

```sh
CLUSTER=devnet    # or the mainnet cluster name
mkdir -p ~/.ambit-secret/solana/$CLUSTER
chmod 700 ~/.ambit-secret ~/.ambit-secret/solana ~/.ambit-secret/solana/$CLUSTER

# The deployer. Write down the seed phrase it prints: it is the only backup of this key.
solana-keygen new --outfile ~/.ambit-secret/solana/$CLUSTER/deployer.json

# The program keypair: the one whose address `declare_id!` names.
cp <path to>/ambit_account-keypair.json ~/.ambit-secret/solana/$CLUSTER/
chmod 600 ~/.ambit-secret/solana/$CLUSTER/*.json

echo 'AMBIT_SECRET_DIR=~/.ambit-secret' >> .env      # at the repo root
```

Then check both keys and run the script without sending anything:

```sh
solana-keygen pubkey ~/.ambit-secret/solana/$CLUSTER/ambit_account-keypair.json   # the program ID
solana-keygen pubkey ~/.ambit-secret/solana/$CLUSTER/deployer.json
pnpm deploy:program --network <chain ID> --dry-run          # add --upgrade if it is deployed
```

Make sure the deployer holds enough SOL before deploying. A deployment or an upgrade first writes
the program to a buffer account, which needs the rent of the whole binary
(`solana rent <size of the .so in bytes>`). An upgrade gets that rent back when it completes. The
script does not check the balance.

Each cluster has its own folder and its own deployer. For mainnet:

- never reuse a devnet key, and create the keys on the machine that will deploy,
- the program keypair must be the one whose address the source declares, so the program has the
  same address on every cluster,
- deployment is still refused by the script (see below), so the folder can be prepared but not
  used yet.

### Options

| Option      | Default                                       | Meaning                                                              |
| ----------- | --------------------------------------------- | -------------------------------------------------------------------- |
| `--network` | Devnet                                        | A Solana chain ID listed in `config/networks.json`                   |
| `--rpc-url` | `SOLANA_RPC_URL`, then the network's `rpcUrl` | The RPC to deploy through                                            |
| `--upgrade` | Off                                           | Required to replace a program that is already deployed               |
| `--dry-run` | Off                                           | Run the checks, print the plan, send nothing                         |
| `--write`   | Off                                           | Record `programs.ambitAccount` and `programs.ambitAccountBinaryHash` |

The script stops before sending anything when:

- the RPC serves another cluster than the chain ID names (it compares the genesis hash),
- the network is mainnet: deployment there is disabled until the upgrade authority is decided,
- `AMBIT_SECRET_DIR` is not set, or a key file is missing or readable by other users,
- the program keypair, `declare_id!` in the source and `config/networks.json` do not all name
  the same address,
- the program has no build for the cluster, or `ambitSigner` in `config/networks.json` is not the
  `AMBIT_SIGNER` the source declares for it,
- the program is already deployed and `--upgrade` is missing, or the reverse,
- `deployer.json` is not the program's upgrade authority.

**An upgrade replaces the code behind every account.** A build that changes an account layout
makes the accounts already on the cluster unreadable, so say so before upgrading a cluster other
people use.

**An RPC URL with an API key** goes in `SOLANA_RPC_URL`. Never put a key or a keyed URL in
`config/networks.json`.

After `--write`, add the deploy transaction and the date to the table in `config/README.md`.

## A mandate on devnet (Solana)

```sh
pnpm devnet:mandate account --wallet <keypair file>
pnpm devnet:mandate fund    --wallet <keypair file> --account <address> --amount 10
pnpm devnet:mandate create  --wallet <keypair file> --account <address> \
                            --agent <public key> --payee <address> [--payee <address>]
pnpm devnet:mandate revoke  --wallet <keypair file> --account <address> --rule <id>
pnpm devnet:mandate show    --account <address>
```

One step per run, through `@ambit-xyz/solana`, against the program already on devnet. It is the
way to get a real mandate to test an agent against, and each step prints what it did as JSON.

- `--wallet` is a Solana CLI keypair file. It becomes the account's owner: it signs every step
  and pays the fees and the rents. Use a devnet key, never a deploy key. Mainnet is refused.
- `account` creates a smart account with a new random ID, and the vault's token account for
  every asset the network lists.
- `fund` moves `--amount` of `--asset` (default `USDC`) from the wallet into the vault. The
  wallet must hold it: devnet USDC comes from [Circle's faucet](https://faucet.circle.com).
- `create` builds a mandate from the options, validates it against the cluster's clock and
  installs it. `--agent` is the public key the agent will sign with, for example of a key made
  with `solana-keygen new`. The agent key also pays the fee of each payment, so it needs a little
  SOL. `--out <file>` saves the mandate JSON. An invalid mandate prints its errors and sends
  nothing.
- `revoke` removes the rule and returns its rent to the wallet.
- `show` reads the account and its mandates, with what each has spent in its current window and
  the vault's balance. It needs no wallet.

| Option          | Default       | Meaning                                  |
| --------------- | ------------- | ---------------------------------------- |
| `--id`          | `devnet-test` | The mandate's `id`, also its agent label |
| `--per-payment` | `5`           | Cap per payment, in units of the asset   |
| `--per-period`  | `20`          | Cap per period                           |
| `--period`      | `1d`          | `1h`, `1d`, `7d` or `30d`                |
| `--days`        | `30`          | Days until the mandate ends              |
| `--network`     | Devnet        | As for `deploy:program`                  |
| `--rpc-url`     | See above     | As for `deploy:program`                  |

## Compile a mandate

```sh
pnpm compile:mandate                                     # list the fixtures
pnpm compile:mandate basic                               # a fixture, latest testnet ledger
pnpm compile:mandate expired --ledger 1000000 --now 2026-11-20T00:00:00Z   # offline
pnpm compile:mandate ./my-mandate.json                   # any mandate file
```

Runs `compile` from `@ambit-xyz/stellar` on a mandate and prints the result: the rule, the
`ambit-policy` params and the spending-limit params of the two owner calls that would install it,
or the validation errors (exit code 1). Nothing is sent and no key is needed.

The mandate is either a `.json` file path or a fixture from `tests/fixtures/mandates/valid/` and
`invalid/`, named by any part of its file name that matches only one fixture: `basic`,
`valid/basic`, `smallest`, `expired`, `tooManyPayees`. A name that matches several (`schema`) or
none prints the candidates. With no argument, the script lists every fixture.

- `--ledger` and `--now` go together. Without them the latest ledger and its close time are read
  from the network's RPC, so `rule.validUntil` counts from the real ledger. With them nothing is
  read from the network and every run gives the same output.
- `--network` is a CAIP-2 ID, default `stellar:testnet`. The supported assets and the verifier
  and policy addresses come from that network's entry in `config/networks.json`.
  `stellar:pubnet` has no addresses there yet, so `--network stellar:pubnet` stops with
  "not set".
- A relative file path is taken from the repo root.
- Bytes print as hex and stroop amounts as decimal strings (20 USDC is `"200000000"`).
- The script and the packages it uses (`mandate`, `core`, `stellar`) are rebuilt first, so the
  output reflects the current source.

## Compile vectors

```sh
python3 scripts/compile-vectors.py           # rewrite the vectors
python3 scripts/compile-vectors.py --check   # check the committed vectors are current
python3 scripts/solana-compile-vectors.py [--check]   # the same for the Solana compiler
```

Writes `tests/fixtures/mandates/hash-vectors.json` and `compile-vectors.json`: the expected
mandate hash (`@ambit-xyz/mandate`) and `compile()` output (`@ambit-xyz/stellar`) for every fixture in
`tests/fixtures/mandates/valid/`. It is a second implementation of the hash and compile rules in
Python's standard library, sharing no code with the package, so the tests compare against values
the package did not produce. Run it after
adding or changing a valid fixture, then `pnpm format`.

`solana-compile-vectors.py` does the same for `compile()` of `@ambit-xyz/solana`: it writes
`tests/fixtures/solana/compile-vectors.json` from the fixtures in
`tests/fixtures/solana/mandates/valid/`, down to the bytes of the `add_context_rule` instruction
and the address of the new rule.
