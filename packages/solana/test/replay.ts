import { readFileSync } from "node:fs";
import { type Address, address } from "@solana/kit";
import type { ClientContext, SolanaRpc } from "../src/context.js";
import { SOLANA_DEVNET } from "../src/profile.js";

type Captured = { address: string; owner: string; data: string };

/**
 * Accounts read from devnet once: a smart account with its owner rule, a mandate rule that has
 * made two payments (2 and 3.000001), the vault's token account and the Clock sysvar.
 */
export const captured = JSON.parse(
  readFileSync(
    new URL("../../../tests/fixtures/solana/devnet-accounts.json", import.meta.url),
    "utf8",
  ),
) as {
  programId: string;
  mint: string;
  agent: string;
  payee: string;
  ruleId: number;
  accounts: Record<"clock" | "account" | "ownerRule" | "mandateRule" | "vaultTokens", Captured>;
};

export const pending = <T>(value: T | (() => T)) => ({
  send: async () => (typeof value === "function" ? (value as () => T)() : value),
});

const getMultipleAccounts = (addresses: Address[]) =>
  pending({
    context: { slot: 1n },
    value: addresses.map((requested) => {
      const hit = Object.values(captured.accounts).find((a) => a.address === requested);
      if (!hit) return null;
      return {
        data: [hit.data, "base64"],
        executable: false,
        lamports: 1n,
        owner: hit.owner,
        space: 0n,
      };
    }),
  });

export const replayContext = (
  { ambitSigner = null }: { ambitSigner?: Address | null } = {},
  rpc: object = {},
): ClientContext => ({
  network: SOLANA_DEVNET,
  programAddress: address(captured.programId),
  ambitSigner,
  assets: [{ symbol: "USDC", contract: captured.mint, decimals: 6 }],
  rpc: { getMultipleAccounts, ...rpc } as unknown as SolanaRpc,
  pollIntervalMs: 0,
});
