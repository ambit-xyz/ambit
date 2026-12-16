import { readdirSync, readFileSync } from "node:fs";
import { type Mandate, mandateHash } from "@ambit-xyz/mandate";
import { bytesToHex } from "@noble/hashes/utils.js";
import { AccountRole, isSignerRole, isWritableRole } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { type CompileContext, type CompiledMandate, compile } from "./compile.js";
import { SOLANA_DEVNET } from "./profile.js";

const FIXTURES = new URL("../../../tests/fixtures/", import.meta.url);
const read = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, FIXTURES), "utf8")) as unknown;

type JsonContext = Omit<CompileContext, "now"> & { now: string };
type Vectors = {
  context: Record<string, JsonContext>;
  vectors: { fixture: string; compiled: unknown }[];
};

// Expected outputs are written by `scripts/solana-compile-vectors.py`, an independent reference
// in Python with no code shared with this package, for a fixed context.
const { context, vectors } = read("solana/compile-vectors.json") as Vectors;

const ctxFor = (mandate: unknown): CompileContext => {
  const given = (mandate as { network?: string }).network ?? "";
  const { now, ...rest } = (context[given] ?? context[SOLANA_DEVNET]) as JsonContext;
  return { ...rest, now: new Date(now) };
};

const toJson = (c: CompiledMandate) => ({
  ...c,
  args: {
    context: { kind: "token", mint: c.args.context.__kind === "Token" && c.args.context.mint },
    name: bytesToHex(new Uint8Array(c.args.name)),
    validUntil: Number(c.args.validUntil),
    signers: c.args.signers.map((signer) => ({
      kind: signer.__kind.toLowerCase(),
      publicKey: signer.fields[0],
    })),
    policies: c.args.policies.map((policy) => {
      if (policy.__kind === "SpendingLimit") {
        const [{ limit, periodSeconds }] = policy.fields;
        return { kind: "spendingLimit", limit: limit.toString(), periodSeconds };
      }
      const [{ mandateHash: hash, maxPerPayment, payees }] = policy.fields;
      return {
        kind: "payees",
        mandateHash: bytesToHex(new Uint8Array(hash)),
        maxPerPayment: maxPerPayment.toString(),
        payees,
      };
    }),
  },
  instruction: {
    programId: c.instruction.programAddress,
    accounts: c.instruction.accounts.map(({ address, role }) => ({
      address,
      signer: isSignerRole(role),
      writable: isWritableRole(role),
    })),
    data: bytesToHex(c.instruction.data),
  },
});

const compiled = async (input: unknown, ctx = ctxFor(input)): Promise<CompiledMandate> => {
  const result = await compile(input, ctx);
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.errors)}`);
  return result.compiled;
};

const errorsOf = async (input: unknown, ctx = ctxFor(input)) => {
  const result = await compile(input, ctx);
  if (result.ok) throw new Error("expected errors");
  return result.errors.map((error) => `${error.code}:${error.path}`);
};

const basic = read("solana/mandates/valid/basic.json") as Mandate;

describe("compile", () => {
  it("has a vector for every valid fixture", async () => {
    const fixtures = readdirSync(new URL("solana/mandates/valid/", FIXTURES)).map(
      (file) => `valid/${file}`,
    );
    expect(vectors.map((v) => v.fixture).sort()).toEqual(fixtures.sort());
  });

  it.each(vectors)(
    "matches the reference for $fixture",
    async ({ fixture, compiled: expected }) => {
      expect(toJson(await compiled(read(`solana/mandates/${fixture}`)))).toEqual(expected);
    },
  );

  it("gives the same output for the same input", async () => {
    expect(await compiled(basic)).toEqual(await compiled(structuredClone(basic)));
  });

  it("takes the new rule's address from the rule ID", async () => {
    const first = await compiled(basic);
    const later = await compiled(basic, { ...ctxFor(basic), ruleId: 7 });
    expect(later.ruleId).toBe(7);
    expect(later.rule).not.toBe(first.rule);
    expect(later.instruction.accounts[4]?.address).toBe(later.rule);
  });

  it("lets another key pay the fee and the rent", async () => {
    const payer = basic.payees[0] as string;
    const { accounts } = (await compiled(basic, { ...ctxFor(basic), payer })).instruction;
    const [first, authority] = accounts;
    expect(first).toEqual({ address: payer, role: AccountRole.WRITABLE_SIGNER });
    expect(authority?.address).toBe(ctxFor(basic).owner);
  });

  it("ends the rule at the second the mandate names", async () => {
    expect((await compiled(basic)).args.validUntil).toBe(
      BigInt(Date.parse(basic.validUntil) / 1000),
    );
  });
});

describe("compile refuses", () => {
  it("a Stellar mandate", async () => {
    expect(await errorsOf(read("mandates/valid/basic.json"))).toEqual([
      "chainNotSupported:network",
    ]);
  });

  it("a mandate for another Solana network than the context's", async () => {
    const mainnet = read("solana/mandates/valid/mainnet-at-pilot-cap-twenty-payees.json");
    expect(await errorsOf(mainnet, ctxFor(basic))).toContain("networkMismatch:network");
  });

  it("addresses that are not 32-byte public keys", async () => {
    const stellarKey = "GCIH3MURWFMXVT6IDMJLGMJETA5C7YRFIJ6ETUJL372UCJAVU35VN7RI";
    const bad = {
      ...basic,
      account: stellarKey,
      agent: { ...basic.agent, signer: { type: "ed25519", publicKey: "1111" } },
      payees: [basic.payees[0], basic.payees[1]?.slice(0, 30)],
    };
    expect(await errorsOf(bad)).toEqual([
      "invalidAddress:account",
      "invalidAddress:agent.signer.publicKey",
      "invalidAddress:payees.1",
    ]);
  });

  it("a mint that is not the asset's on the network", async () => {
    const other = { ...basic, asset: { ...basic.asset, contract: basic.account } };
    expect(await errorsOf(other)).toEqual(["assetContractMismatch:asset.contract"]);
  });

  it("more decimals than the asset has", async () => {
    const precise = { ...basic, limits: { ...basic.limits, maxPerPayment: "0.0000001" } };
    expect(await errorsOf(precise)).toEqual(["schema:limits.maxPerPayment"]);
  });

  it("an amount above u64", async () => {
    const huge = { ...basic, limits: { ...basic.limits, maxPerPeriod: "18446744073710" } };
    expect(await errorsOf(huge)).toEqual(["amountTooLarge:limits.maxPerPeriod"]);
  });

  it("more than the pilot cap on mainnet", async () => {
    const mainnet = read(
      "solana/mandates/valid/mainnet-at-pilot-cap-twenty-payees.json",
    ) as Mandate;
    const over = { ...mainnet, limits: { ...mainnet.limits, maxPerPeriod: "100.000001" } };
    expect(await errorsOf(over)).toEqual(["pilotCap:limits.maxPerPeriod"]);
  });
});

describe("mandate hash", () => {
  // The hash is of the mandate document, by the chain-neutral package. Each chain package only
  // carries it to the chain, so a mandate has one hash whichever path installs it.
  type HashVector = { fixture: string; sha256: string };
  const stellarVectors = read("mandates/hash-vectors.json") as HashVector[];

  it.each(vectors)("on the rule is the chain-neutral hash of $fixture", async ({ fixture }) => {
    const mandate = read(`solana/mandates/${fixture}`) as Mandate;
    const { mandateHash: onRule, args, instruction } = await compiled(mandate);
    const [payees] = args.policies;
    expect(onRule).toBe(mandateHash(mandate));
    expect(
      payees?.__kind === "Payees" && bytesToHex(new Uint8Array(payees.fields[0].mandateHash)),
    ).toBe(onRule);
    expect(bytesToHex(instruction.data)).toContain(onRule);
  });

  it.each(stellarVectors)(
    "of $fixture is the one the Stellar path pins",
    async ({ fixture, sha256 }) => {
      expect(mandateHash(read(`mandates/${fixture}`) as Mandate)).toBe(sha256);
    },
  );

  it("does not depend on the chain a field value belongs to", async () => {
    const stellar = read("mandates/valid/basic.json") as Mandate;
    const swapped: Mandate = { ...basic, account: stellar.account };
    expect(mandateHash(swapped)).not.toBe(mandateHash(basic));
    expect(mandateHash({ ...swapped, account: basic.account })).toBe(mandateHash(basic));
  });
});
