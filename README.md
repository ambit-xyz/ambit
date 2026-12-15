# Ambit

Spending mandates for AI agents on Stellar. A business sets what an agent may pay (asset, cap per
payment, cap per period, payees, end date). The rules run inside an OpenZeppelin smart account,
so a payment outside the mandate never moves funds. Every attempt is written to an evidence log.

## Layout

```
contracts/stellar/ambit-policy
                         Rust, Soroban policy: payee allow-list, cap per payment, transfer only
contracts/solana/ambit-account
                         Rust, Anchor program: smart account, context rules, payee and
                         period policies. Its own Cargo workspace. Devnet only
packages/mandate         mandate schema, validator, hash; names no chain (no network code)
packages/core            shared types, ChainAdapter and ChainModule, network config helpers,
                         pre-check (no network code)
packages/stellar         everything that knows Stellar: profile, compiler, adapter, RPC, signing
packages/cli             `ambit` command: agent keys, mandates, payment check
packages/sdk             ambit.fetch(), x402 and MPP adapters (not built yet)
packages/evidence        evidence writer, hash chain verify, export (not built yet)
packages/mcp             MCP server (not built yet)
apps/dashboard           owner dashboard, Next.js static export (not built yet)
config/networks.json     per-network addresses
scripts/                 deploy scripts per chain (see scripts/README.md), mandate compile tool
spike/                   throwaway testnet experiments, not part of the workspace
tests/e2e                rule matrix and CLI on testnet, against contracts deployed per run
tests/fixtures           tables shared by the Rust and TypeScript tests
```

Licensed under Apache-2.0: see `LICENSE`.

## Requirements

- Node 22.12 or later, pnpm 10
- Rust (version pinned in `rust-toolchain.toml`, installed by rustup), target `wasm32v1-none`
- For `contracts/solana`: Solana CLI 4.1.2 and Anchor CLI 1.2.2
- `stellar-cli` 25.2.0 or later. soroban-sdk 28 builds WASM only through `stellar contract build`,
  plain `cargo build --target wasm32v1-none` fails

## Commands

```sh
pnpm install
pnpm build            # TypeScript packages
pnpm test             # vitest
pnpm lint             # biome
pnpm dashboard:dev
pnpm test:testnet     # needs network, deploys a fresh account on testnet
pnpm test:e2e         # needs network and `stellar contract build`, see tests/e2e/README.md
pnpm deploy:account --network stellar:testnet --owner G...

cargo test            # contracts
stellar contract build

cd contracts/solana   # Solana program
anchor build          # program and IDL. `cargo build-sbf` builds the program alone
cargo test            # needs the built program in target/deploy
pnpm deploy:program --dry-run --upgrade   # from the repo root, see scripts/README.md
```
