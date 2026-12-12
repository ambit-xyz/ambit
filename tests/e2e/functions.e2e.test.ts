import { addr, i128, invoke, u32 } from "@ambit-xyz/stellar/low-level";
import { afterAll, beforeAll, describe, inject, it } from "vitest";
import { latestLedger, network } from "./chain.js";
import { createWorld, UNIT, type World } from "./world.js";

// Functions: the mandate rule covers the token, but only `transfer` passes ambit-policy.
describe("token functions other than transfer", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Token functions other than transfer");
  });
  afterAll(() => w?.report());

  const allowance = (from: string, spender: string) =>
    w.view(w.token, "allowance", [addr(from), addr(spender)]);

  it("refuses approve", async () => {
    const expiry = (await latestLedger(w.config)) + 1000;
    await w.refused(
      {
        contract: w.token,
        fn: "approve",
        args: [addr(w.account), addr(w.stranger), i128(5n * UNIT), u32(expiry)],
      },
      {
        label: "approve",
        from: "ambitPolicy",
        code: 9003,
        reason: "functionNotAllowed",
        unchanged: () => allowance(w.account, w.stranger),
      },
    );
  });

  it("refuses burn", async () => {
    await w.refused(
      { contract: w.token, fn: "burn", args: [addr(w.account), i128(1n * UNIT)] },
      {
        label: "burn",
        from: "ambitPolicy",
        code: 9003,
        reason: "functionNotAllowed",
        unchanged: () => w.balance(w.account),
      },
    );
  });

  it("refuses transfer_from with an allowance in place", async () => {
    // A holder lets the account spend for it, so only the mandate stops the call.
    await w.mint(w.stranger, 10n * UNIT);
    const expiry = (await latestLedger(w.config)) + 1000;
    const approved = await invoke({
      network,
      config: w.config,
      source: w.strangerKey,
      contract: w.token,
      fn: "approve",
      args: [addr(w.stranger), addr(w.account), i128(10n * UNIT), u32(expiry)],
    });
    if (!approved.ok) throw new Error(`approve: ${approved.error}`);

    await w.refused(
      {
        contract: w.token,
        fn: "transfer_from",
        args: [addr(w.account), addr(w.stranger), addr(w.payee), i128(1n * UNIT)],
      },
      {
        label: "transfer_from",
        from: "ambitPolicy",
        code: 9003,
        reason: "functionNotAllowed",
        unchanged: async () => [
          await allowance(w.stranger, w.account),
          await w.balance(w.stranger),
          await w.balance(w.payee),
        ],
      },
    );
  });
});
