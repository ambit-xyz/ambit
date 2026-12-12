import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { waitPast } from "./chain.js";
import { createWorld, UNIT, type World } from "./world.js";

// Period cap: 20 units per window. The window is shortened to 20 ledgers (about 100 seconds) so
// the test can see it pass.
const PERIOD = 20;

describe("period cap", () => {
  let w: World;
  let first = 0;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Period cap", {
      limits: { maxPerPayment: "10", maxPerPeriod: "20", period: "1h" },
      periodLedgers: PERIOD,
    });
  });
  afterAll(() => w?.report());

  it("pays up to the period cap", async () => {
    first = await w.pay(10n * UNIT);
    await w.pay(10n * UNIT);
    const left = await w.check(1n);
    expect(left.remaining.period).toBe(0n);
  });

  it("refuses one base unit more inside the window, on the ledger too", async () => {
    const forced = await w.refused(w.transfer(1n), {
      label: "period cap + 1 stroop",
      from: "spendingLimit",
      code: 3221,
      reason: "periodCapReached",
      check: { amount: 1n, to: w.payee, reason: "periodCapReached" },
      unchanged: async () => [await w.balance(w.account), await w.balance(w.payee)],
    });
    // Refused inside the window, not because the test ran late.
    expect(forced.ledger).toBeLessThan(first + PERIOD);
  });

  it("pays again once the first payment has left the window", async () => {
    await waitPast(w.config, first + PERIOD - 1);
    const answer = await w.check(10n * UNIT);
    expect(answer.ok).toBe(true);
    await w.pay(10n * UNIT);
    expect(await w.balance(w.payee)).toBe(30n * UNIT);
  });
});
