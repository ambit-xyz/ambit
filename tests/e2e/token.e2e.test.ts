import { Keypair } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createWorld, UNIT, type World } from "./world.js";

// Token: a payment the mandate allows can still fail inside the asset contract. It fails before
// the account is asked to authorize it, so the asset's own code is the only error, read by the
// asset contract that raised it.
describe("asset contract refusals", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Asset contract refusals", {
      limits: { maxPerPayment: "5000", maxPerPeriod: "5000", period: "1h" },
    });
  });
  afterAll(() => w?.report());

  it("names a balance too low for the payment", async () => {
    // The account holds 1000.
    const refusal = await w.simulatedRefusal(w.transfer(2000n * UNIT), "balance too low");
    expect(refusal).toEqual({
      reason: "insufficientBalance",
      errors: [{ source: w.token, code: 10 }],
    });
  });

  it("names a payee without a trustline, and one whose account does not exist", async () => {
    // The submitter's account exists but holds no trustline for the asset.
    const payees = [
      ["payee without a trustline", w.submitter.publicKey()],
      ["payee that does not exist", Keypair.random().publicKey()],
    ] as const;
    for (const [label, to] of payees) {
      const refusal = await w.simulatedRefusal(w.transfer(1n * UNIT, to), label);
      expect(refusal, label).toEqual({
        reason: "payeeCannotReceive",
        errors: [{ source: w.token, code: 13 }],
      });
    }
  });
});
