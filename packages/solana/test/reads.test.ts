import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { clusterTime, listMandates, listRules, readAccount, readMandate } from "../src/reads.js";
import { vaultAddress } from "../src/utils/address.js";
import { captured, replayContext } from "./replay.js";

const ctx = replayContext();
const account = captured.accounts.account.address;

describe("reads, replayed from devnet", () => {
  it("reads the account", async () => {
    const info = await readAccount(ctx, account);
    expect(info).toMatchObject({ address: account, nextRuleId: 2, defaultRuleCount: 1 });
    expect(info?.accountId).toMatch(/^[0-9a-f]{64}$/);
    expect(info?.vault).toBe(await vaultAddress(ctx.programAddress, address(account)));
  });

  it("reads a mandate with what it spent and the vault's balance", async () => {
    const now = await clusterTime(ctx);
    expect(await readMandate(ctx, account, captured.ruleId)).toEqual({
      chain: ctx.network,
      account,
      ruleId: captured.ruleId,
      name: "replay",
      mandateHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      agents: [captured.agent],
      payees: [captured.payee],
      asset: { symbol: "USDC", contract: captured.mint },
      decimals: 6,
      maxPerPayment: 5_000_000n,
      period: {
        limit: 8_000_000n,
        seconds: 86_400,
        mandatePeriod: "1d",
        spent: 5_000_001n,
        payments: 2,
        maxPayments: 256,
      },
      validUntil: expect.any(Number),
      expired: false,
      balance: 94_999_999n,
      readAt: now,
    });
  });

  it("lists the account's rules and its mandates", async () => {
    expect((await listRules(ctx, account)).map((rule) => rule.id)).toEqual([0, captured.ruleId]);
    expect(await listMandates(ctx, account)).toEqual([
      await readMandate(ctx, account, captured.ruleId),
    ]);
  });

  it("finds nothing where there is no account, rule or mandate", async () => {
    const elsewhere = captured.payee;
    expect(await readAccount(ctx, elsewhere)).toBeNull();
    expect(await listRules(ctx, elsewhere)).toEqual([]);
    expect(await listMandates(ctx, elsewhere)).toEqual([]);
    expect(await readMandate(ctx, account, 7)).toBeNull();
    expect(await readMandate(ctx, account, 0)).toBeNull();
  });

  it("does not take a rule address for an account", async () => {
    expect(await readAccount(ctx, captured.accounts.mandateRule.address)).toBeNull();
  });

  it("leaves out a mandate on an asset the network does not list", async () => {
    const other = { ...ctx, assets: [{ symbol: "USDC", contract: captured.payee, decimals: 6 }] };
    expect(await listMandates(other, account)).toEqual([]);
    expect(await readMandate(other, account, captured.ruleId)).toBeNull();
  });
});
