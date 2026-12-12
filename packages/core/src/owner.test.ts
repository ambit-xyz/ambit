import { type Mandate, mandateHash } from "@ambit-xyz/mandate";
import { describe, expect, it } from "vitest";
import type { ChainAdapter, ChainPosition } from "./adapter.js";
import { MandateInstallError, UnsupportedAsset } from "./errors.js";
import {
  accountMandates,
  checkOnChain,
  createAccount,
  findOnChain,
  installPlan,
  isPrunable,
  nextPosition,
  prepareCreate,
  preparePrune,
  prepareRevoke,
  prunePlan,
  revokePlan,
} from "./owner.js";
import type { OwnerSigner } from "./signer.js";
import type { OnChainMandate } from "./types.js";

const UNIT = 10_000_000n;
const AT: ChainPosition = { position: 1_000, time: new Date("2026-12-01T00:00:00Z") };
const OWNER: OwnerSigner = { address: "G-OWNER", sign: async () => new Uint8Array(64) };

const onChain = (over: Partial<OnChainMandate> = {}): OnChainMandate => ({
  chain: "stellar:testnet",
  account: "C-ACCOUNT",
  ruleRef: "1",
  name: "ambit:11111111",
  mandateHash: "11".repeat(32),
  agents: ["G-AGENT"],
  payees: ["G-PAYEE"],
  asset: { symbol: "USDC", contract: "C-USDC" },
  decimals: 7,
  maxPerPayment: 20n * UNIT,
  period: {
    limit: 100n * UNIT,
    length: 17_280,
    lengthUnit: "ledger",
    history: [],
    maxPayments: 815,
  },
  validUntil: { position: 5_000, unit: "ledger", approxTime: null },
  installState: "complete",
  ...over,
});

/** A mandate file as `prepareCreate` reads it; the fake chain compiles anything. */
const file = (over: Record<string, unknown> = {}) => ({
  id: "new",
  account: "C-ACCOUNT",
  agent: { label: "agent", signer: { type: "ed25519", publicKey: "G-NEW-AGENT" } },
  asset: { symbol: "USDC", contract: "C-USDC" },
  ...over,
});

/** A chain with `rules` on one account. Records every call by name. */
const fakeChain = (rules: OnChainMandate[], over: Partial<ChainAdapter> = {}) => {
  const calls: string[] = [];
  const adapter: ChainAdapter = {
    chain: "stellar:testnet",
    currentPosition: async () => {
      calls.push("currentPosition");
      return AT;
    },
    createAccount: async (owner) => {
      calls.push(`createAccount ${owner.address}`);
      return { account: "C-NEW", txHashes: ["a1"] };
    },
    compile: (m) => {
      calls.push("compile");
      return { ok: true, compiled: { from: m } };
    },
    installMandate: async () => {
      calls.push("installMandate");
      return { ruleRef: "9", txHashes: ["t1", "t2"] };
    },
    revokeMandate: async (_account, ruleRef) => {
      calls.push(`revokeMandate ${ruleRef}`);
      return { txHashes: [`r${ruleRef}`] };
    },
    findMandate: async (_account, hash) => {
      calls.push("findMandate");
      return rules.find((r) => r.mandateHash === hash)?.ruleRef ?? null;
    },
    readMandate: async (_account, ruleRef) => {
      calls.push("readMandate");
      return rules.find((r) => r.ruleRef === ruleRef) ?? null;
    },
    listMandates: async () => {
      calls.push("listMandates");
      return rules;
    },
    refusalReason: () => ({ reason: "unknown", errors: [] }),
    ...over,
  };
  return { adapter, calls };
};

const unlisted = () => new UnsupportedAsset("C-ACCOUNT", "3", "C-OTHER");

describe("positions", () => {
  it("runs a payment at the next position, and prunes what has ended or lacks its cap", () => {
    expect(nextPosition(AT)).toBe(1_001);
    const ends = (position: number) =>
      onChain({ validUntil: { position, unit: "ledger", approxTime: null } });
    // The last valid position is still valid.
    expect(isPrunable(ends(1_001), 1_001)).toBe(false);
    expect(isPrunable(ends(1_000), 1_001)).toBe(true);
    expect(isPrunable(onChain({ installState: "incomplete" }), 1_001)).toBe(true);
  });
});

describe("createAccount", () => {
  it("creates an account for the owner, in one call", async () => {
    const { adapter, calls } = fakeChain([]);
    const owner = { address: "G-OWNER", sign: async () => new Uint8Array(64) };
    expect(await createAccount(adapter, owner)).toEqual({ account: "C-NEW", txHashes: ["a1"] });
    expect(calls).toEqual(["createAccount G-OWNER"]);
  });
});

describe("findOnChain", () => {
  const rule = onChain();

  it("finds a mandate by its hash", async () => {
    const { adapter } = fakeChain([rule]);
    const found = await findOnChain(adapter, {
      account: "C-ACCOUNT",
      mandateHash: rule.mandateHash,
    });
    expect(found).toMatchObject({ at: AT, ruleRef: "1", mandate: rule, expired: false });
  });

  it("uses a rule named directly without looking up the hash", async () => {
    const { adapter, calls } = fakeChain([rule]);
    const found = await findOnChain(adapter, {
      account: "C-ACCOUNT",
      ruleRef: "1",
      mandateHash: "ff".repeat(32),
    });
    expect(found.mandate).toBe(rule);
    expect(calls).not.toContain("findMandate");
  });

  it("keeps a rule named directly that holds no mandate, and drops one found by hash", async () => {
    const gone = fakeChain([rule], { readMandate: async () => null });
    expect((await findOnChain(gone.adapter, { account: "C-ACCOUNT", ruleRef: "7" })).ruleRef).toBe(
      "7",
    );
    expect(
      (await findOnChain(gone.adapter, { account: "C-ACCOUNT", mandateHash: rule.mandateHash }))
        .ruleRef,
    ).toBeNull();
  });

  it("finds nothing without a rule or a hash", async () => {
    const { adapter } = fakeChain([rule]);
    expect(await findOnChain(adapter, { account: "C-ACCOUNT" })).toMatchObject({
      ruleRef: null,
      mandate: null,
    });
  });

  it("says a mandate has expired when it ends before the next position", async () => {
    const ended = onChain({ validUntil: { position: 1_000, unit: "ledger", approxTime: null } });
    const { adapter } = fakeChain([ended]);
    expect((await findOnChain(adapter, { account: "C-ACCOUNT", ruleRef: "1" })).expired).toBe(true);
  });

  it("throws on an unlisted asset, unless told to count it as found", async () => {
    const { adapter } = fakeChain([], {
      readMandate: async () => {
        throw unlisted();
      },
    });
    const query = { account: "C-ACCOUNT", ruleRef: "3" };
    await expect(findOnChain(adapter, query)).rejects.toBeInstanceOf(UnsupportedAsset);
    const found = await findOnChain(adapter, query, { unreadable: true });
    expect(found).toMatchObject({ ruleRef: "3", mandate: null });
    expect(found.unreadable).toBeInstanceOf(UnsupportedAsset);
  });
});

describe("accountMandates", () => {
  const ended = onChain({
    ruleRef: "2",
    validUntil: { position: 900, unit: "ledger", approxTime: null },
  });
  const incomplete = onChain({ ruleRef: "3", installState: "incomplete", period: null });

  it("lists every mandate and which ones prune removes", async () => {
    const { adapter } = fakeChain([onChain(), ended, incomplete]);
    const listed = await accountMandates(adapter, "C-ACCOUNT");
    expect(listed.mandates.map((m) => m.ruleRef)).toEqual(["1", "2", "3"]);
    expect(listed.prunable.map((m) => m.ruleRef)).toEqual(["2", "3"]);
  });

  it("keeps only the expired ones when asked", async () => {
    const { adapter } = fakeChain([onChain(), ended, incomplete]);
    const listed = await accountMandates(adapter, "C-ACCOUNT", { expiredOnly: true });
    expect(listed.mandates.map((m) => m.ruleRef)).toEqual(["2"]);
  });
});

describe("checkOnChain", () => {
  const rule = onChain();
  const query = { account: "C-ACCOUNT", ruleRef: "1" };

  it("answers at the next position, in the mandate's asset by default", async () => {
    const { adapter } = fakeChain([rule]);
    const checked = await checkOnChain(adapter, query, { to: "G-PAYEE", amount: "12.5" });
    if (!checked.ok) throw new Error("expected an answer");
    expect(checked.payment).toEqual({
      network: "stellar:testnet",
      asset: "C-USDC",
      to: "G-PAYEE",
      amount: 125_000_000n,
    });
    expect(checked.result.ok).toBe(true);
    expect(checked.explanation).toContain("Allowed");
  });

  it("refuses an amount with more decimals than the asset has", async () => {
    const { adapter } = fakeChain([rule]);
    const checked = await checkOnChain(adapter, query, { to: "G-PAYEE", amount: "0.123456789" });
    expect(checked).toMatchObject({ ok: false, reason: "badAmount" });
  });

  it("answers ruleNotFound when no rule holds the mandate", async () => {
    const { adapter } = fakeChain([]);
    const checked = await checkOnChain(
      adapter,
      { account: "C-ACCOUNT", mandateHash: rule.mandateHash },
      { to: "G-PAYEE", amount: "1" },
    );
    expect(checked.ok && checked.result).toMatchObject({ ok: false, reason: "ruleNotFound" });
  });

  it("is stricter than the chain when the file's hash differs", async () => {
    const { adapter } = fakeChain([rule]);
    const checked = await checkOnChain(
      adapter,
      { ...query, mandateHash: "ff".repeat(32) },
      { to: "G-PAYEE", amount: "1" },
    );
    expect(checked.ok && checked.result).toMatchObject({ ok: false, reason: "hashMismatch" });
  });
});

describe("prepareCreate", () => {
  it("plans an install after one read of the account's mandates", async () => {
    const { adapter, calls } = fakeChain([onChain()]);
    const input = file();
    const checked = await prepareCreate(adapter, input);
    if (!checked.ok) throw new Error(checked.reason);
    expect(checked.plan).toMatchObject({
      at: AT,
      mandateHash: mandateHash(input as unknown as Mandate),
      compiled: { from: input },
      startsLater: false,
    });
    expect(calls).toEqual(["currentPosition", "compile", "listMandates"]);
  });

  it("returns the validator's errors and reads no mandate", async () => {
    const errors = [{ code: "expired", path: "validUntil", message: "ended" }];
    const { adapter, calls } = fakeChain([], {
      compile: () => ({ ok: false, errors }) as never,
    });
    expect(await prepareCreate(adapter, file())).toEqual({ ok: false, reason: "invalid", errors });
    expect(calls).not.toContain("listMandates");
  });

  it("refuses a mandate already on the chain", async () => {
    const input = file();
    const { adapter } = fakeChain([
      onChain({ ruleRef: "5", mandateHash: mandateHash(input as unknown as Mandate) }),
    ]);
    expect(await prepareCreate(adapter, input)).toEqual({
      ok: false,
      reason: "alreadyInstalled",
      ruleRef: "5",
    });
  });

  it("refuses a second active mandate for the same agent and asset", async () => {
    const clash = onChain({ ruleRef: "6", agents: ["G-NEW-AGENT"] });
    const { adapter } = fakeChain([clash]);
    expect(await prepareCreate(adapter, file())).toEqual({
      ok: false,
      reason: "duplicateAgent",
      clash,
    });
  });

  it("allows it once the other mandate has ended at the next position", async () => {
    const ended = onChain({
      agents: ["G-NEW-AGENT"],
      validUntil: { position: 1_000, unit: "ledger", approxTime: null },
    });
    const { adapter } = fakeChain([ended]);
    expect((await prepareCreate(adapter, file())).ok).toBe(true);
  });

  it("flags a start date the chain will not wait for", async () => {
    const { adapter } = fakeChain([]);
    const checked = await prepareCreate(adapter, file({ validFrom: "2026-12-05T00:00:00Z" }));
    expect(checked.ok && checked.plan.startsLater).toBe(true);
  });

  it("lets an unlisted asset on the account throw", async () => {
    const { adapter } = fakeChain([], {
      listMandates: async () => {
        throw unlisted();
      },
    });
    await expect(prepareCreate(adapter, file())).rejects.toBeInstanceOf(UnsupportedAsset);
  });

  it("installs the planned mandate, and passes an install error on", async () => {
    const { adapter, calls } = fakeChain([]);
    const checked = await prepareCreate(adapter, file());
    if (!checked.ok) throw new Error(checked.reason);
    expect(await installPlan(checked.plan, OWNER)).toEqual({
      ruleRef: "9",
      txHashes: ["t1", "t2"],
    });
    expect(calls.at(-1)).toBe("installMandate");

    const failing = fakeChain([], {
      installMandate: async () => {
        throw new MandateInstallError("refused", null, true);
      },
    });
    const again = await prepareCreate(failing.adapter, file());
    if (!again.ok) throw new Error(again.reason);
    await expect(installPlan(again.plan, OWNER)).rejects.toBeInstanceOf(MandateInstallError);
  });
});

describe("prepareRevoke", () => {
  const rule = onChain();

  it("plans the removal of the file's rule", async () => {
    const { adapter, calls } = fakeChain([rule]);
    const checked = await prepareRevoke(adapter, {
      account: "C-ACCOUNT",
      mandateHash: rule.mandateHash,
    });
    if (!checked.ok) throw new Error(checked.reason);
    expect(checked.plan.found).toMatchObject({ ruleRef: "1", mandate: rule });
    expect(await revokePlan(checked.plan, OWNER)).toEqual({ txHashes: ["r1"] });
    expect(calls.at(-1)).toBe("revokeMandate 1");
  });

  it("finds nothing to remove", async () => {
    const { adapter } = fakeChain([]);
    const byHash = await prepareRevoke(adapter, {
      account: "C-ACCOUNT",
      mandateHash: "ff".repeat(32),
    });
    expect(byHash).toMatchObject({ ok: false, reason: "notFound" });
    const byRule = await prepareRevoke(adapter, { account: "C-ACCOUNT", ruleRef: "4" });
    expect(byRule).toMatchObject({ ok: false, reason: "notFound" });
  });

  it("refuses a named rule that holds another mandate than the file", async () => {
    const { adapter } = fakeChain([rule]);
    expect(
      await prepareRevoke(adapter, {
        account: "C-ACCOUNT",
        ruleRef: "1",
        mandateHash: "ff".repeat(32),
      }),
    ).toEqual({ ok: false, reason: "otherMandate", ruleRef: "1", onChainHash: rule.mandateHash });
  });

  it("still removes a rule on an unlisted asset", async () => {
    const { adapter } = fakeChain([], {
      readMandate: async () => {
        throw unlisted();
      },
    });
    const checked = await prepareRevoke(adapter, { account: "C-ACCOUNT", ruleRef: "3" });
    expect(checked.ok && checked.plan.found.unreadable).toBeInstanceOf(UnsupportedAsset);
  });
});

describe("preparePrune and prunePlan", () => {
  const ended = (ruleRef: string) =>
    onChain({ ruleRef, validUntil: { position: 900, unit: "ledger", approxTime: null } });

  it("plans nothing when every mandate is active and complete", async () => {
    const { adapter } = fakeChain([onChain()]);
    expect((await preparePrune(adapter, "C-ACCOUNT")).mandates).toEqual([]);
  });

  it("removes each planned mandate in turn and goes on past a failure", async () => {
    const { adapter, calls } = fakeChain([onChain(), ended("2"), ended("3"), ended("4")], {
      revokeMandate: async (_account, ruleRef) => {
        calls.push(`revokeMandate ${ruleRef}`);
        if (ruleRef === "3") throw new Error("refused");
        return { txHashes: [`r${ruleRef}`] };
      },
    });
    const plan = await preparePrune(adapter, "C-ACCOUNT");
    expect(plan.mandates.map((m) => m.ruleRef)).toEqual(["2", "3", "4"]);
    const heard: string[] = [];
    const outcomes = await prunePlan(plan, OWNER, (o) => heard.push(`${o.ruleRef} ${o.ok}`));
    expect(heard).toEqual(["2 true", "3 false", "4 true"]);
    expect(outcomes[1]).toMatchObject({ ruleRef: "3", ok: false, error: new Error("refused") });
    expect(calls.filter((c) => c.startsWith("revokeMandate"))).toEqual([
      "revokeMandate 2",
      "revokeMandate 3",
      "revokeMandate 4",
    ]);
  });
});
