// The rule matrix on devnet: for every check `transfer` makes, one payment that passes and one
// that is refused, against the program already deployed there. Cases run in order on one account,
// since the period cap counts what earlier cases paid.
import { address } from "@solana/kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getAddContextRuleInstruction,
  getRemoveContextRuleInstruction,
  getTransferInstructionAsync,
  ruleContext,
  ruleSigner,
} from "../../src/generated/index.js";
import {
  OWNER_RULE_ID,
  ruleAddress,
  TransactionRefused,
  tokenAccountAddress,
} from "../../src/index.js";
import { writeSummary } from "./summary.js";
import {
  balanceOf,
  createWorld,
  expectInstructionRefused,
  expectPaid,
  expectRefused,
  install,
  mandateFor,
  sweep,
  transferOf,
  UNIT,
  VAULT_FUNDS,
  type World,
} from "./world.js";

const DAY = 86_400;
const PER_PAYMENT = 5n * UNIT;
const PER_PERIOD = 8n * UNIT;
const LIMITS = { maxPerPayment: "5", maxPerPeriod: "8", period: "1h" } as const;

/** Long enough to install the mandate and pay once before it ends. */
const SHORT_LIFE_SECONDS = 45;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let world: World;
let rule: number;

beforeAll(async () => {
  world = await createWorld();
  rule = await install(
    world,
    mandateFor(world, "matrix", (await world.client.clusterTime()) + DAY, LIMITS),
  );
});

afterAll(async () => {
  writeSummary("Solana rule matrix (devnet)");
  if (world) await sweep(world);
});

describe("a mandate rule", () => {
  it("is read back as the mandate that was installed", async () => {
    const mandate = await world.client.readMandate(world.account, rule);
    expect(mandate).toMatchObject({
      ruleId: rule,
      name: "matrix",
      agents: [world.agent.address],
      payees: [world.payee],
      maxPerPayment: PER_PAYMENT,
      period: { limit: PER_PERIOD, seconds: 3_600, mandatePeriod: "1h", spent: 0n, payments: 0 },
      expired: false,
      balance: VAULT_FUNDS,
    });
    const listed = await world.client.listMandates(world.account);
    expect(listed).toEqual([{ ...mandate, readAt: listed[0]?.readAt }]);
  });

  it("pays a listed payee exactly the cap per payment", async () => {
    await expectPaid(world, "pay the cap per payment", transferOf(world, rule, PER_PAYMENT));
  });

  it("refuses a payee that is not listed", async () => {
    const to = world.stranger.address;
    await expectRefused(
      world,
      "unlisted payee",
      transferOf(world, rule, UNIT, { to }),
      "payeeNotAllowed",
    );
  });

  it("refuses a payee without a token account before anything is sent", async () => {
    const to = world.client.programId;
    const built = await world.client.buildTransfer(transferOf(world, rule, UNIT, { to }));
    expect(await world.client.simulateTransfer(built)).toMatchObject({
      ok: false,
      refusal: { reason: "payeeCannotReceive" },
    });
  });

  it("refuses one base unit above the cap per payment, and zero", async () => {
    await expectRefused(
      world,
      "cap per payment + 1",
      transferOf(world, rule, PER_PAYMENT + 1n),
      "amountAboveCap",
    );
    await expectRefused(world, "zero", transferOf(world, rule, 0n), "amountNotPositive");
  });

  it("pays up to the cap per period, then refuses one base unit more", async () => {
    await expectPaid(
      world,
      "pay up to the period cap",
      transferOf(world, rule, PER_PERIOD - PER_PAYMENT),
    );
    await expectRefused(world, "period cap + 1", transferOf(world, rule, 1n), "periodCapReached");

    const mandate = await world.client.readMandate(world.account, rule);
    expect(mandate?.period).toMatchObject({ spent: PER_PERIOD, payments: 2 });
    expect(mandate?.balance).toBe(VAULT_FUNDS - PER_PERIOD);
  });

  it("refuses a key that is not a signer of the rule", async () => {
    const agent = world.stranger.address;
    await expectRefused(
      world,
      "signed by a stranger",
      transferOf(world, rule, 1n, { agent }),
      "noSigner",
    );
  });

  it("refuses another token the vault holds", async () => {
    const asset = world.otherMint;
    await expectRefused(
      world,
      "another token",
      transferOf(world, rule, 1n, { asset }),
      "ruleNotApplicable",
    );
  });

  it("refuses a rule that was never created", async () => {
    await expectRefused(world, "no such rule", transferOf(world, rule + 100, 1n), "ruleNotFound");
  });
});

describe("the agent", () => {
  const programAddress = () => address(world.client.programId);
  const rulePda = (ruleId: number) => ruleAddress(programAddress(), address(world.account), ruleId);

  const ownerRuleForItself = async (ownerRuleId: number, ruleId: number) =>
    getAddContextRuleInstruction(
      {
        payer: world.agent.signer,
        authority: world.agent.signer,
        smartAccount: address(world.account),
        ownerRule: await rulePda(ownerRuleId),
        rule: await rulePda(ruleId),
        context: ruleContext("Default"),
        name: new Uint8Array(32),
        validUntil: null,
        signers: [ruleSigner("Ed25519", [world.agent.address])],
        policies: [],
        assertion: null,
      },
      { programAddress: programAddress() },
    );

  it("cannot pay without Ambit's signature", async () => {
    const mint = address(world.mint);
    const alone = await getTransferInstructionAsync(
      {
        authority: world.agent.signer,
        smartAccount: address(world.account),
        rule: await rulePda(rule),
        mint,
        source: await tokenAccountAddress(mint, world.vault),
        destination: await tokenAccountAddress(mint, world.payee),
        amount: 1n,
        assertion: null,
      },
      { programAddress: programAddress() },
    );
    await expectInstructionRefused(
      world,
      "agent pays without Ambit",
      world.agent.signer,
      alone,
      "ambitSignerMissing",
    );
  });

  it("cannot add a rule, under the owner rule or under its own", async () => {
    const next = (await world.client.readAccount(world.account))?.nextRuleId as number;
    await expectInstructionRefused(
      world,
      "agent adds a rule under the owner rule",
      world.agent.signer,
      await ownerRuleForItself(OWNER_RULE_ID, next),
      "noSigner",
    );
    await expectInstructionRefused(
      world,
      "agent adds a rule under its mandate rule",
      world.agent.signer,
      await ownerRuleForItself(rule, next),
      "ruleNotApplicable",
    );
    expect((await world.client.readAccount(world.account))?.nextRuleId).toBe(next);
  });

  it("cannot remove a rule", async () => {
    const remove = getRemoveContextRuleInstruction(
      {
        authority: world.agent.signer,
        smartAccount: address(world.account),
        ownerRule: await rulePda(OWNER_RULE_ID),
        rule: await rulePda(rule),
        rentReceiver: world.agent.address,
        assertion: null,
      },
      { programAddress: programAddress() },
    );
    await expectInstructionRefused(
      world,
      "agent removes its rule",
      world.agent.signer,
      remove,
      "noSigner",
    );
    expect(await world.client.readMandate(world.account, rule)).not.toBeNull();
  });
});

describe("the end date", () => {
  it("pays before it and refuses after it", async () => {
    const validUntil = (await world.client.clusterTime()) + SHORT_LIFE_SECONDS;
    const shortLived = await install(world, mandateFor(world, "short-lived", validUntil, LIMITS));
    await expectPaid(world, "pay before the end date", transferOf(world, shortLived, 1n));

    while ((await world.client.clusterTime()) <= validUntil) await sleep(2_000);

    await expectRefused(
      world,
      "pay after the end date",
      transferOf(world, shortLived, 1n),
      "expired",
    );
    expect(await world.client.readMandate(world.account, shortLived)).toMatchObject({
      expired: true,
    });
    await world.client.revokeMandate(world.owner, world.account, shortLived);
  });
});

describe("the owner", () => {
  it("revokes the mandate, and the agent can no longer pay", async () => {
    await world.client.revokeMandate(world.owner, world.account, rule);

    await expectRefused(world, "pay after revoke", transferOf(world, rule, 1n), "ruleNotFound");
    expect(await world.client.readMandate(world.account, rule)).toBeNull();
    expect(await world.client.listMandates(world.account)).toEqual([]);
  });

  it("cannot remove the last owner rule", async () => {
    const removal = world.client.revokeMandate(world.owner, world.account, OWNER_RULE_ID);
    await expect(removal).rejects.toThrow(TransactionRefused);
    await expect(removal).rejects.toMatchObject({ refusal: { reason: "lastDefaultRule" } });
  });

  it("withdraws what is left in the vault", async () => {
    const asset = world.mint;
    const left = await balanceOf(world.mint, world.vault);
    await world.client.withdraw(world.owner, { account: world.account, asset, amount: left });

    expect(await balanceOf(world.mint, world.vault)).toBe(0n);
    expect(await balanceOf(world.mint, world.owner.address)).toBe(left);
  });

  it("funds the vault from its own token account", async () => {
    const asset = world.mint;
    await world.client.fund(world.owner, { account: world.account, asset, amount: UNIT });
    expect(await balanceOf(world.mint, world.vault)).toBe(UNIT);
  });
});
