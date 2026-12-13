# Solana spike

Throwaway devnet experiments for `ambit-account`. Not part of the workspace, not built by CI,
not production code.

The owner key is the local Solana CLI wallet (`~/.config/solana/id.json`), read at runtime. The
agent key, the mint and the payees are created fresh on every run. No secret is stored here.
`results/` holds public devnet addresses and signatures only.

```sh
cd contracts/solana && anchor build   # the script reads the IDL from its target/idl
cd ../../spike/solana && pnpm install --ignore-workspace
npx tsx src/01-devnet-flow.ts       # create, pay, simulate each refusal, revoke
```

`RPC_URL` overrides the default public devnet endpoint, which rate-limits.
