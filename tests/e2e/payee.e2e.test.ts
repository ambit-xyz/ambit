import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createWorld, UNIT, type World } from "./world.js";

// Payee list: only listed payees can be paid.
describe("payee list", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Payee list");
  });
  afterAll(() => w?.report());

  it("pays a listed payee", async () => {
    await w.pay(1n * UNIT);
    expect(await w.balance(w.payee)).toBe(1n * UNIT);
  });

  it("refuses a payee that is not listed, on the ledger too", async () => {
    // The stranger holds a trustline, so the token would accept the transfer: only the mandate
    // stops it.
    await w.refused(w.transfer(1n * UNIT, w.stranger), {
      label: "unlisted payee",
      from: "ambitPolicy",
      code: 9006,
      reason: "payeeNotAllowed",
      check: { amount: 1n * UNIT, to: w.stranger, reason: "payeeNotAllowed" },
      unchanged: async () => [await w.balance(w.account), await w.balance(w.stranger)],
    });
  });
});
