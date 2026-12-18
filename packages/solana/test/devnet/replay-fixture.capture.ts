import { writeFileSync } from "node:fs";
import { type Address, address } from "@solana/kit";
import { SYSVAR_CLOCK_ADDRESS } from "@solana/sysvars";
import { afterAll, it } from "vitest";
import { OWNER_RULE_ID, ruleAddress, tokenAccountAddress } from "../../src/utils/address.js";
import { createWorld, expectPaid, install, mandateFor, sweep, transferOf, UNIT } from "./world.js";

const FIXTURE = new URL("../../../../tests/fixtures/solana/devnet-accounts.json", import.meta.url);
const DAY_SECONDS = 86_400;

/** What the offline tests expect of the mandate: its name, its caps and the two payments made. */
const MANDATE_ID = "replay";
const LIMITS = { maxPerPayment: "5", maxPerPeriod: "8", period: "1d" } as const;
const PAYMENTS = [2n * UNIT, 3n * UNIT + 1n];

const world = await createWorld();

afterAll(() => sweep(world));

it("writes the accounts the offline tests replay", async () => {
  const { ctx, client, mint, vault } = world;
  const validUntil = (await client.clusterTime()) + 30 * DAY_SECONDS;
  const ruleId = await install(world, mandateFor(world, MANDATE_ID, validUntil, LIMITS));
  for (const [index, amount] of PAYMENTS.entries()) {
    await expectPaid(world, `payment ${index + 1}`, transferOf(world, ruleId, amount));
  }

  const account = address(world.account);
  const addresses: Record<string, Address> = {
    clock: SYSVAR_CLOCK_ADDRESS,
    account,
    ownerRule: await ruleAddress(ctx.programAddress, account, OWNER_RULE_ID),
    mandateRule: await ruleAddress(ctx.programAddress, account, ruleId),
    vaultTokens: await tokenAccountAddress(mint, vault),
  };
  const names = Object.keys(addresses);
  const { value } = await ctx.rpc
    .getMultipleAccounts(Object.values(addresses), { encoding: "base64" })
    .send();
  const accounts = Object.fromEntries(
    names.map((name, index) => {
      const found = value[index];
      if (!found) throw new Error(`${name} is not on the cluster`);
      return [name, { address: addresses[name], owner: found.owner, data: found.data[0] }];
    }),
  );

  const fixture = {
    programId: ctx.programAddress,
    mint,
    agent: world.agent.address,
    payee: world.payee,
    owner: world.owner.address,
    ruleId,
    accounts,
  };
  writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`);
});
