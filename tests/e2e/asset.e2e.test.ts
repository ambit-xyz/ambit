import { afterAll, beforeAll, describe, inject, it } from "vitest";
import { createWorld, UNIT, type World } from "./world.js";

// Asset: the mandate rule covers one token contract. A second token the account holds is not
// covered, so no rule applies to a transfer of it.
describe("another asset", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Another asset", { otherToken: true });
  });
  afterAll(() => w?.report());

  it("refuses a transfer of a token the mandate does not cover, on the ledger too", async () => {
    await w.refused(w.transfer(1n * UNIT, w.payee, w.otherToken), {
      label: "other asset",
      from: "account",
      code: 3002,
      reason: "ruleNotApplicable",
      check: { amount: 1n * UNIT, to: w.payee, asset: w.otherToken, reason: "assetMismatch" },
      unchanged: async () => [
        await w.balance(w.account, w.otherToken),
        await w.balance(w.payee, w.otherToken),
      ],
    });
  });
});
