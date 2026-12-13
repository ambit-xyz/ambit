import { readFileSync } from "node:fs";
import {
  type CheckReason,
  type OnChainMandate,
  preCheck,
  type RefusalReason,
} from "@ambit-xyz/core";
import { describe, expect, it } from "vitest";
import { stellar } from "../src/adapter.js";
import { toPeriod } from "../src/window.js";
import { loadNetwork } from "./testnet.js";

// The pre-check parity table, also run by the Rust test against the real account and policies
// (contracts/stellar/ambit-policy/tests/parity.rs). Here each row's spending-limit data goes through the
// adapter's own mapping (`toPeriod`), then the pre-check at the payment's ledger, which is where
// the chain computes its window. The row's chain code is mapped back to a reason the way the
// adapter maps a refused payment.

type Fields = Record<string, unknown>;
type Row = {
  name: string;
  mandate?: Fields;
  payment?: Fields;
  history?: { at: number; amount: string; count?: number }[];
  expected: "ok" | CheckReason;
  remaining: { perPayment: string; period: string | null; periodResetsAt: number | null };
  chain: number | null;
  stricter?: string;
};
type Table = { start: number; defaults: { mandate: Fields; payment: Fields }; rows: Row[] };

const table = JSON.parse(
  readFileSync(new URL("../../../tests/fixtures/checks.json", import.meta.url), "utf8"),
) as Table;

const NETWORK = "stellar:testnet";
const config = loadNetwork(NETWORK);
const adapter = stellar({ network: NETWORK, config });
const ASSET = "mandate-asset";
const ACCOUNT = "the-account";
const HASH = "aa".repeat(32);

/** The reason the adapter gives a chain code, with the code raised by the contract that owns it. */
const chainReason = (code: number): RefusalReason => {
  const source =
    code >= 9000
      ? (config.policies.ambitPolicy as string)
      : code >= 3220
        ? (config.policies.spendingLimit as string)
        : ACCOUNT;
  return adapter.refusalReason(ACCOUNT, [{ source, code }]).reason;
};

// The chain raises one code, `UnvalidatedContext`, for a rule that has ended and for a call to
// another contract; the pre-check can tell them apart.
const SAME_ON_CHAIN: Partial<Record<CheckReason, RefusalReason>> = {
  expired: "ruleNotApplicable",
  assetMismatch: "ruleNotApplicable",
};

const evaluate = (row: Row) => {
  const m = { ...table.defaults.mandate, ...row.mandate };
  const p = { ...table.defaults.payment, ...row.payment };
  const at = table.start + (p.at as number);
  const history = (row.history ?? []).flatMap((entry) =>
    Array.from({ length: entry.count ?? 1 }, () => ({
      amount: BigInt(entry.amount),
      ledger: table.start + entry.at,
    })),
  );
  const mandate: OnChainMandate | null =
    m.state === "revoked"
      ? null
      : {
          chain: NETWORK,
          account: "account",
          ruleRef: "1",
          name: "ambit:aaaaaaaa",
          mandateHash: HASH,
          agents: ["agent"],
          payees: m.payees as string[],
          asset: { symbol: "USDC", contract: ASSET },
          decimals: 7,
          maxPerPayment: BigInt(m.maxPerPayment as string),
          period:
            m.state === "noLimit"
              ? null
              : toPeriod({
                  spendingLimit: BigInt(m.periodCap as string),
                  periodLedgers: m.period as number,
                  history,
                  // Never read: the window comes from the history.
                  cachedTotalSpent: history.reduce((sum, e) => sum + e.amount, 0n),
                }),
          validUntil:
            m.validUntil === null
              ? null
              : {
                  position: table.start + (m.validUntil as number),
                  unit: "ledger",
                  approxTime: null,
                },
          installState: m.state === "noLimit" ? "incomplete" : "complete",
        };
  return preCheck({
    mandate,
    payment: {
      network: p.network === "other" ? "stellar:pubnet" : NETWORK,
      asset: p.asset === "other" ? "another-asset" : ASSET,
      to: p.to as string,
      amount: BigInt(p.amount as string),
    },
    position: at,
    localHash: p.file === "stale" ? "bb".repeat(32) : HASH,
  });
};

describe("pre-check parity table", () => {
  it("has rows for every reason the pre-check can give", () => {
    const reasons = new Set(table.rows.map((r) => r.expected));
    expect([...reasons].sort()).toEqual(
      [
        "ok",
        "ruleNotFound",
        "networkMismatch",
        "assetMismatch",
        "expired",
        "incomplete",
        "hashMismatch",
        "payeeNotAllowed",
        "amountNotPositive",
        "amountAboveCap",
        "periodCapReached",
        "periodHistoryFull",
      ].sort(),
    );
  });

  it.each(table.rows.map((row) => [row.name, row] as const))("%s", (_, row) => {
    const result = evaluate(row);
    expect(result.ok ? "ok" : result.reason).toBe(row.expected);
    expect(result.remaining).toEqual({
      perPayment: BigInt(row.remaining.perPayment),
      period: row.remaining.period === null ? null : BigInt(row.remaining.period),
      periodResetsAt:
        row.remaining.periodResetsAt === null ? null : table.start + row.remaining.periodResetsAt,
    });

    // The pre-check and the chain agree, except where the row says why the pre-check is stricter.
    if (row.chain === null || row.stricter !== undefined) return;
    if (row.expected === "ok") {
      expect(row.chain).toBe(0);
    } else {
      expect(row.chain).not.toBe(0);
      expect(chainReason(row.chain)).toBe(SAME_ON_CHAIN[row.expected] ?? row.expected);
    }
  });

  it("explains every row where the pre-check is stricter than the chain", () => {
    for (const row of table.rows.filter((r) => r.stricter !== undefined)) {
      expect(row.expected, row.name).not.toBe("ok");
      expect(["incomplete", "hashMismatch"], row.name).toContain(row.expected);
    }
  });
});
