import { afterAll, beforeAll, describe, inject, it } from "vitest";
import { createWorld, UNIT, type World } from "./world.js";

// Signer: the rule has policies, so the account lets a call with no signature reach them.
// ambit-policy refuses it, whoever built it.
describe("no signer", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "No signer");
  });
  afterAll(() => w?.report());

  it("refuses a payment with an empty signer map, on the ledger too", async () => {
    await w.refused(
      { ...w.transfer(1n * UNIT), key: null },
      {
        label: "empty signer map",
        from: "ambitPolicy",
        code: 9011,
        reason: "noSigner",
        unchanged: async () => [await w.balance(w.account), await w.balance(w.payee)],
      },
    );
  });
});
