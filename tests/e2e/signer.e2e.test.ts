import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createWorld, UNIT, type World } from "./world.js";

// Signer: the rule has policies, so the account lets a call with no signature reach them.
// ambit-policy refuses it, whoever built it. A signature by another key fails in the verifier.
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

  it("names a signature made with another key than the agent's", async () => {
    const forged = {
      address: w.agent.publicKey(),
      sign: async (message: Uint8Array) => w.strangerKey.sign(Buffer.from(message)),
    };
    const refusal = await w.simulatedRefusal(
      { ...w.transfer(1n * UNIT), key: forged },
      "signature by another key",
    );
    expect(refusal.reason).toBe("badSignature");
    expect(refusal.errors).toEqual([
      { source: w.config.verifiers.ed25519, code: expect.any(Number), host: "crypto" },
    ]);
  });
});
