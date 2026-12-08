import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createWorld, UNIT, type World } from "./world.js";

// Revoke: once the owner removes the rule, the agent's next payment finds no rule.
describe("revoke", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Revoke");
  });
  afterAll(() => w?.report());

  it("pays before the revoke", async () => {
    await w.pay(1n * UNIT);
  });

  it("refuses after the owner revokes, on the ledger too", async () => {
    const { txHashes } = await w.adapter.revokeMandate(w.account, w.ruleRef, w.ownerSigner);
    for (const hash of txHashes) w.note("owner revoked the mandate", hash);
    expect(await w.adapter.readMandate(w.account, w.ruleRef)).toBeNull();

    await w.refused(w.transfer(1n * UNIT), {
      label: "after revoke",
      from: "account",
      code: 3000,
      reason: "ruleNotFound",
      check: { amount: 1n * UNIT, to: w.payee, reason: "ruleNotFound" },
      unchanged: async () => [await w.balance(w.account), await w.balance(w.payee)],
    });
    expect(await w.balance(w.payee)).toBe(1n * UNIT);
  });
});
