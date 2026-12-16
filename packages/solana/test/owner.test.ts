import type { Mandate } from "@ambit-xyz/mandate";
import { AccountRole, address, generateKeyPairSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { compileMandate } from "../src/owner.js";
import { clusterTime } from "../src/reads.js";
import { ruleAddress } from "../src/utils/address.js";
import { captured, replayContext } from "./replay.js";

const ctx = replayContext();
const owner = (await generateKeyPairSigner()).address;
const DAY = 86_400;

const mandateAt = (now: number, account = captured.accounts.account.address): Mandate => ({
  version: "ambit-mandate/0",
  id: "second-agent",
  network: ctx.network,
  account,
  agent: { label: "second", signer: { type: "ed25519", publicKey: captured.agent } },
  asset: { symbol: "USDC", contract: captured.mint },
  limits: { maxPerPayment: "1", maxPerPeriod: "10", period: "7d" },
  payees: [captured.payee],
  validUntil: new Date((now + DAY) * 1000).toISOString(),
  description: "Compiled against the chain",
});

describe("compileMandate", () => {
  it("takes the next rule ID from the account and the time from the cluster", async () => {
    const now = await clusterTime(ctx);
    const result = await compileMandate(ctx, mandateAt(now), owner);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));

    const { compiled } = result;
    expect(compiled.ruleId).toBe(2);
    expect(compiled.rule).toBe(await ruleAddress(ctx.programAddress, address(compiled.account), 2));
    expect(compiled.args.validUntil).toBe(BigInt(now + DAY));
    expect(compiled.instruction.accounts[1]).toEqual({
      address: owner,
      role: AccountRole.READONLY_SIGNER,
    });
  });

  it("judges the end date by the cluster's clock, not the local one", async () => {
    const now = await clusterTime(ctx);
    const ended = { ...mandateAt(now), validUntil: new Date(now * 1000).toISOString() };
    const result = await compileMandate(ctx, ended, owner);
    expect(result).toMatchObject({ ok: false, errors: [{ code: "expired" }] });
  });

  it("returns the errors of an invalid mandate without reading its account", async () => {
    const result = await compileMandate(ctx, { account: "not an address" }, captured.agent);
    expect(result.ok).toBe(false);
  });

  it("stops when the mandate names an address that is not a smart account", async () => {
    const now = await clusterTime(ctx);
    const elsewhere = compileMandate(ctx, mandateAt(now, captured.mint), captured.agent);
    await expect(elsewhere).rejects.toThrow("is not a smart account");
  });
});
