import { describe, expect, it } from "vitest";
import {
  type CheckResult,
  explainCheck,
  findDuplicateAgent,
  isExpiredAt,
  type PaymentRequest,
  preCheck,
} from "./check.js";
import type { OnChainMandate } from "./types.js";

// Which payment passes is pinned by the parity table (tests/fixtures/checks.json), run here by
// @ambit-xyz/stellar and against the real contracts in Rust. These tests cover the sentences.

const UNIT = 10_000_000n;
const mandate: OnChainMandate = {
  chain: "stellar:testnet",
  account: "C-ACCOUNT",
  ruleRef: "4",
  name: "ambit:12345678",
  mandateHash: "aa".repeat(32),
  agents: ["G-AGENT"],
  payees: ["G-PAYEE"],
  asset: { symbol: "USDC", contract: "C-USDC" },
  decimals: 7,
  maxPerPayment: 20n * UNIT,
  period: {
    limit: 100n * UNIT,
    length: 1_500,
    lengthUnit: "ledger",
    // At position 1000 the window starts after -500, so it holds both: 87.5 USDC, oldest at 500.
    history: [
      { amount: 80n * UNIT, position: 500 },
      { amount: 7n * UNIT + 5_000_000n, position: 900 },
    ],
    maxPayments: 815,
  },
  validUntil: { position: 5_000, unit: "ledger", approxTime: null },
  installState: "complete",
};
const pay = (over: Partial<PaymentRequest> = {}): PaymentRequest => ({
  network: "stellar:testnet",
  asset: "C-USDC",
  to: "G-PAYEE",
  amount: 5n * UNIT,
  ...over,
});
const explain = (over: Partial<PaymentRequest> = {}, m: OnChainMandate | null = mandate) => {
  const payment = pay(over);
  return explainCheck(preCheck({ mandate: m, payment, position: 1_000 }), m, payment);
};

describe("explainCheck", () => {
  it("says what is left after an allowed payment", () => {
    expect(explain()).toBe("Allowed: 5 USDC to G-PAYEE. 7.5 USDC left in this period after it.");
  });

  it("names the cap and when more frees up", () => {
    expect(explain({ amount: 21n * UNIT })).toBe(
      "Over the cap per payment: at most 20 USDC per payment.",
    );
    expect(explain({ amount: 13n * UNIT })).toBe(
      "Over the cap per period: 12.5 USDC left in this period. More frees up at ledger 2000.",
    );
  });

  it.each([
    [{ to: "G-OTHER" }, "G-OTHER is not an allowed payee of this mandate."],
    [{ amount: 0n }, "The amount must be more than 0."],
    [
      { network: "stellar:pubnet" },
      "The payment is on stellar:pubnet, the mandate on stellar:testnet.",
    ],
    [{ asset: "C-EURC" }, "The payment is in C-EURC, the mandate only allows USDC (C-USDC)."],
  ])("explains %o", (over, sentence) => {
    expect(explain(over)).toBe(sentence);
  });

  it("explains a mandate that cannot pay at all", () => {
    expect(explain({}, null)).toBe(
      "No mandate rule: it was revoked, or never installed on this account.",
    );
    const ended = { ...mandate, validUntil: { position: 999, unit: "ledger", approxTime: null } };
    expect(explain({}, ended)).toBe("The mandate has ended.");
    const incomplete = { ...mandate, period: null, installState: "incomplete" as const };
    expect(explain({}, incomplete)).toContain("missing its period cap");
  });

  it("explains a full payment history and an out-of-date file", () => {
    const period = mandate.period as NonNullable<OnChainMandate["period"]>;
    const history = [
      { amount: 1n, position: 500 },
      ...Array.from({ length: 814 }, () => ({ amount: 1n, position: 900 })),
    ];
    const full = { ...mandate, period: { ...period, history } };
    expect(explain({ amount: 1n }, full)).toBe(
      "This period already holds 815 payments, the most the chain keeps. More frees up at ledger 2000.",
    );
    const payment = pay();
    const stale: CheckResult = preCheck({
      mandate,
      payment,
      position: 1_000,
      localHash: "bb".repeat(32),
    });
    expect(explainCheck(stale, mandate, payment)).toContain("the file is out of date");
  });
});

describe("isExpiredAt", () => {
  it("treats the end position as still valid", () => {
    expect(isExpiredAt(mandate, 5_000)).toBe(false);
    expect(isExpiredAt(mandate, 5_001)).toBe(true);
    expect(isExpiredAt({ ...mandate, validUntil: null }, 1e9)).toBe(false);
  });
});

describe("findDuplicateAgent", () => {
  const other = { ...mandate, ruleRef: "5", asset: { symbol: "EURC", contract: "C-EURC" } };

  it("finds a mandate of the same agent and asset that can still pay", () => {
    expect(findDuplicateAgent([other, mandate], "G-AGENT", "C-USDC", 5_000)?.ruleRef).toBe("4");
  });

  it("counts an incomplete mandate, not an ended one or another agent's", () => {
    const incomplete = { ...mandate, installState: "incomplete" as const, period: null };
    expect(findDuplicateAgent([incomplete], "G-AGENT", "C-USDC", 1_000)).toBe(incomplete);
    expect(findDuplicateAgent([mandate], "G-AGENT", "C-USDC", 5_001)).toBeUndefined();
    expect(findDuplicateAgent([mandate], "G-OTHER", "C-USDC", 1_000)).toBeUndefined();
  });
});
