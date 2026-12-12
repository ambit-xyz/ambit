import { createRpc, getSpendingLimitData } from "@ambit-xyz/stellar/low-level";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { network, waitPast } from "./chain.js";
import { createWorld, UNIT, type World } from "./world.js";

// After a quiet window the policy's running total is stale: it only drops old payments when the
// next one runs. The pre-check computes the window from the history instead, and the chain agrees
// with it.
const PERIOD = 20;

describe("period cap after a quiet window", () => {
  let w: World;
  let paid = 0;
  const data = async () => {
    const rpc = createRpc(w.config, network);
    const latest = await rpc.latestLedger();
    return getSpendingLimitData(rpc, w.account, w.ruleId, { minLedger: latest.sequence });
  };

  beforeAll(async () => {
    w = await createWorld(inject("config"), "Period cap after a quiet window", {
      limits: { maxPerPayment: "20", maxPerPeriod: "20", period: "1h" },
      periodLedgers: PERIOD,
    });
  });
  afterAll(() => w?.report());

  it("fills the cap", async () => {
    paid = await w.pay(20n * UNIT);
    expect((await w.check(1n)).ok).toBe(false);
  });

  it("reports the whole cap free once the window has passed, while the chain's total is stale", async () => {
    await waitPast(w.config, paid + PERIOD - 1);
    expect(await data()).toMatchObject({ cachedTotalSpent: 20n * UNIT });
    const answer = await w.check(20n * UNIT);
    expect(answer).toMatchObject({ ok: true, remaining: { period: 20n * UNIT } });
  });

  it("pays the whole cap, and the chain drops the old payment", async () => {
    const ledger = await w.pay(20n * UNIT);
    const after = await data();
    expect(after?.history).toEqual([{ amount: 20n * UNIT, ledger }]);
    expect(after?.cachedTotalSpent).toBe(20n * UNIT);
    expect(await w.balance(w.payee)).toBe(40n * UNIT);
  });
});
