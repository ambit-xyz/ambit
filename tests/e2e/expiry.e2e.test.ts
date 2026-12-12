import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { latestLedger, waitPast } from "./chain.js";
import { createWorld, UNIT, type World } from "./world.js";

// End date: a mandate valid for two minutes. The rule's last valid ledger is read from the chain.
describe("end date", () => {
  let w: World;
  let end = 0;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "End date", { validForSeconds: 120 });
    const onChain = await w.adapter.readMandate(w.account, w.ruleRef);
    end = onChain?.validUntil?.position ?? 0;
  });
  afterAll(() => w?.report());

  it("pays before the end", async () => {
    expect(end).toBeGreaterThan(await latestLedger(w.config));
    await w.pay(1n * UNIT);
  });

  it("refuses after the end ledger, on the ledger too", async () => {
    // The end ledger itself is still valid; the ledger after it is not.
    await waitPast(w.config, end);
    const forced = await w.refused(w.transfer(1n * UNIT), {
      label: "after the end date",
      from: "account",
      code: 3002,
      reason: "ruleNotApplicable",
      check: { amount: 1n * UNIT, to: w.payee, reason: "expired" },
      unchanged: async () => [await w.balance(w.account), await w.balance(w.payee)],
    });
    expect(forced.ledger).toBeGreaterThan(end);
    expect(await w.balance(w.payee)).toBe(1n * UNIT);
  });
});
