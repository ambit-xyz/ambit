import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createWorld, UNIT, type World } from "./world.js";

// Cap per payment: 10 units. Exactly the cap passes, one base unit more does not.
describe("cap per payment", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Cap per payment");
  });
  afterAll(() => w?.report());

  it("pays exactly the cap", async () => {
    await w.pay(10n * UNIT);
    expect(await w.balance(w.payee)).toBe(10n * UNIT);
  });

  it("refuses the cap plus one base unit, on the ledger too", async () => {
    const amount = 10n * UNIT + 1n;
    await w.refused(w.transfer(amount), {
      label: "cap per payment + 1 stroop",
      from: "ambitPolicy",
      code: 9008,
      reason: "amountAboveCap",
      check: { amount, to: w.payee, reason: "amountAboveCap" },
      unchanged: async () => [await w.balance(w.account), await w.balance(w.payee)],
    });
  });
});
