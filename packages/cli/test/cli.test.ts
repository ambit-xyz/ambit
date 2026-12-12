import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ChainAdapter,
  type ChainModule,
  MandateInstallError,
  type OnChainMandate,
  type OwnerSigner,
  UnsupportedAsset,
} from "@ambit-xyz/core";
import { type Mandate, mandateHash } from "@ambit-xyz/mandate";
import { stellarChain } from "@ambit-xyz/stellar";
import { beforeEach, describe, expect, it } from "vitest";
import { type Deps, nodeDeps } from "../src/io.js";
import { run } from "../src/program.js";

const NETWORK = "stellar:testnet";
const CONFIG = new URL("../../../config/networks.json", import.meta.url);
const AT = { position: 1_000_000, time: new Date("2026-11-20T00:00:00Z") };
const UNIT = 10_000_000n;
/** The owner's key, as the fake chain package reads it. */
const OWNER = { secret: "owner-secret", address: "G-OWNER" };

const basic = JSON.parse(
  await readFile(
    new URL("../../../tests/fixtures/mandates/valid/basic.json", import.meta.url),
    "utf8",
  ),
) as Mandate;
const HASH = mandateHash(basic);

/** The rule `basic` would be on, as the chain reports it. */
const onChain = (over: Partial<OnChainMandate> = {}): OnChainMandate => ({
  chain: NETWORK,
  account: basic.account,
  ruleRef: "1",
  name: `ambit:${HASH.slice(0, 8)}`,
  mandateHash: HASH,
  agents: [basic.agent.signer.publicKey],
  payees: basic.payees,
  asset: basic.asset,
  decimals: 7,
  maxPerPayment: 20n * UNIT,
  period: {
    limit: 100n * UNIT,
    length: 17280,
    lengthUnit: "ledger",
    // Leaves the window at AT.position + 500.
    history: [{ amount: 3n * UNIT, position: AT.position + 500 - 17280 }],
    maxPayments: 815,
    mandatePeriod: "1d",
  },
  validUntil: { position: AT.position + 1000, unit: "ledger", approxTime: "2026-11-20T01:23:20Z" },
  installState: "complete",
  ...over,
});

/** A chain with the given rules on it. Compile is the real Stellar one; writes are recorded. */
const fakeChain = (rules: OnChainMandate[] = []) => {
  const writes: { fn: string; owner: string; args: unknown[] }[] = [];
  /** The adapter's reads of an account's mandates, in order. */
  const reads: ("find" | "list")[] = [];
  const state = {
    rules,
    install: async (): Promise<{ ruleRef: string; txHashes: string[] }> => ({
      ruleRef: "4",
      txHashes: ["h1", "h2"],
    }),
    revoke: async (_account: string, ref: string): Promise<{ txHashes: string[] }> => ({
      txHashes: [`h${ref}`],
    }),
    read: async (account: string, ref: string): Promise<OnChainMandate | null> =>
      rules.find((r) => r.account === account && r.ruleRef === ref) ?? null,
    list: async (account: string): Promise<OnChainMandate[]> =>
      rules.filter((r) => r.account === account),
    find: async (account: string, hash: string): Promise<string | null> =>
      rules.find((r) => r.account === account && r.mandateHash === hash)?.ruleRef ?? null,
  };
  const module: ChainModule = {
    namespace: "stellar",
    profile: stellarChain.profile,
    createAdapter: (opts) => {
      const real = stellarChain.createAdapter(opts);
      const adapter: ChainAdapter = {
        chain: opts.network,
        currentPosition: async () => AT,
        createAccount: async (owner) => {
          writes.push({ fn: "createAccount", owner: owner.address, args: [] });
          return { account: "C-NEW-ACCOUNT", txHashes: ["h0"] };
        },
        compile: (m, at) => real.compile(m, at),
        findMandate: (account, hash) => {
          reads.push("find");
          return state.find(account, hash);
        },
        listMandates: (account) => {
          reads.push("list");
          return state.list(account);
        },
        readMandate: (account, ref) => state.read(account, ref),
        installMandate: async (compiled, owner: OwnerSigner) => {
          writes.push({ fn: "install", owner: owner.address, args: [compiled] });
          return state.install();
        },
        revokeMandate: async (account, ruleRef, owner) => {
          writes.push({ fn: "revoke", owner: owner.address, args: [account, ruleRef] });
          return state.revoke(account, ruleRef);
        },
        refusalReason: (_account, errors) => ({ reason: "unknown", errors }),
      };
      return adapter;
    },
    // Like a real chain package, it may quote a bad secret in its error.
    signerFromSecret: (secret) => {
      if (secret !== OWNER.secret) throw new Error(`bad secret: ${secret}`);
      return { address: OWNER.address, sign: async () => new Uint8Array(64) };
    },
    generateAgentKey: () => stellarChain.generateAgentKey(),
  };
  return { module, writes, reads, state };
};

const OLD_ASSET = "C".padEnd(56, "B");

/** The file's mandate is rule 3, on an asset the config no longer lists. */
const unlisted = () => {
  const chain = fakeChain();
  chain.state.find = async (_, hash) => (hash === HASH ? "3" : null);
  chain.state.read = async (account, ref) => {
    throw new UnsupportedAsset(account, ref, OLD_ASSET);
  };
  chain.state.list = async (account) => {
    throw new UnsupportedAsset(account, "3", OLD_ASSET);
  };
  return chain;
};

let dir: string;
let ownerFile: string;
let mandateFile: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ambit-cli-"));
  ownerFile = join(dir, "owner.key");
  await writeFile(ownerFile, `${OWNER.secret}\n`);
  await chmod(ownerFile, 0o600);
  mandateFile = await mandateAt("mandate.json", basic);
});

const mandateAt = async (name: string, m: unknown) => {
  const file = join(dir, name);
  await writeFile(file, `${JSON.stringify(m, null, 2)}\n`);
  return file;
};

/** Runs the CLI against `chain` and collects what it prints. */
const cli = async (
  args: string[],
  chain = fakeChain(),
  over: Partial<Deps> & { answers?: string[] } = {},
) => {
  const out: string[] = [];
  const err: string[] = [];
  const questions: string[] = [];
  const answers = [...(over.answers ?? [])];
  const identityCalls: string[] = [];
  const deps: Deps = {
    modules: [chain.module],
    identities: {
      stellar: async (name) => {
        identityCalls.push(name);
        return OWNER.secret;
      },
    },
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: false,
    ask: async (q) => {
      questions.push(q);
      return answers.shift() ?? "";
    },
    defaultConfig: CONFIG,
    ...over,
  };
  const code = await run(args, deps);
  return {
    code,
    out: out.join("\n"),
    err: err.join("\n"),
    questions,
    identityCalls,
    writes: chain.writes,
    reads: chain.reads,
  };
};

describe("--version", () => {
  it("prints the package version", async () => {
    const r = await cli(["--version"], fakeChain(), { version: "1.2.3" });
    expect(r.code).toBe(0);
    expect(r.out).toBe("1.2.3");
  });
});

describe("account create", () => {
  const args = ["account", "create", "--network", NETWORK, "--owner-file"];

  it("creates an account the owner manages, after a preview", async () => {
    const chain = fakeChain();
    const r = await cli([...args, ownerFile, "--yes"], chain);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`managed only by the owner ${OWNER.address}`);
    expect(r.out).toContain(`Created account C-NEW-ACCOUNT on ${NETWORK}.`);
    expect(r.out).toContain("Transactions: h0");
    expect(chain.writes).toEqual([{ fn: "createAccount", owner: OWNER.address, args: [] }]);
  });

  it("asks first and creates nothing unless the owner says yes", async () => {
    const chain = fakeChain();
    const r = await cli([...args, ownerFile], chain, { interactive: true, answers: ["n"] });
    expect(r.questions).toEqual(["Create this account? [y/N] "]);
    expect(r.code).toBe(1);
    expect(chain.writes).toEqual([]);
  });

  it("needs a network and the owner", async () => {
    const noNetwork = await cli(["account", "create", "--owner-file", ownerFile, "--yes"]);
    expect(noNetwork.code).toBe(1);
    const noOwner = await cli(["account", "create", "--network", NETWORK, "--yes"]);
    expect(noOwner.err).toContain("pass --owner <name> or --owner-file <path>");
  });
});

describe("mandate create", () => {
  const create = (...extra: string[]) => [
    "mandate",
    "create",
    mandateFile,
    "--owner-file",
    ownerFile,
    "--out",
    join(dir, "out", "m.json"),
    ...extra,
  ];

  it("shows a preview, installs with the owner's key and copies the file", async () => {
    const r = await cli(create("--yes"));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Hash          ${HASH}`);
    expect(r.out).toContain("at most 100 USDC per day");
    expect(r.out).toContain(`The owner ${OWNER.address} signs the install`);
    // One read of the account's mandates covers both checks before the install.
    expect(r.reads).toEqual(["list"]);
    expect(r.out).toContain("Installed as rule 4");
    expect(r.out).toContain("Transactions: h1, h2");
    expect(r.writes).toEqual([{ fn: "install", owner: OWNER.address, args: [expect.anything()] }]);
    expect(await readFile(join(dir, "out", "m.json"), "utf8")).toBe(
      await readFile(mandateFile, "utf8"),
    );
  });

  it("refuses to sign without a terminal unless --yes is given", async () => {
    const r = await cli(create());
    expect(r.code).toBe(1);
    expect(r.err).toContain("no terminal to confirm on");
    expect(r.out).toContain("Hash"); // the preview was shown
    expect(r.writes).toEqual([]);
    await expect(readFile(join(dir, "out", "m.json"))).rejects.toThrow();
  });

  it("asks on a terminal and signs only on yes", async () => {
    const no = await cli(create(), fakeChain(), { interactive: true, answers: ["n"] });
    expect(no.questions).toEqual(["Sign and install this mandate? [y/N] "]);
    expect(no.err).toContain("cancelled, nothing was signed");
    expect(no.writes).toEqual([]);

    const yes = await cli(create(), fakeChain(), { interactive: true, answers: ["y"] });
    expect(yes.code).toBe(0);
    expect(yes.writes).toHaveLength(1);
  });

  it("lists every validation error and reads no key", async () => {
    mandateFile = await mandateAt("bad.json", {
      ...basic,
      limits: { ...basic.limits, maxPerPayment: "200" },
      payees: [basic.account],
    });
    const identities = { stellar: async () => expect.fail("the key was read") };
    const r = await cli(
      ["mandate", "create", mandateFile, "--owner", "alice", "--yes"],
      fakeChain(),
      { identities },
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("is not a valid mandate for stellar:testnet");
    expect(r.err).toContain("The cap per payment is larger than the cap per period.");
    expect(r.writes).toEqual([]);
  });

  it("refuses a second active mandate for the same agent and asset, even an incomplete one", async () => {
    const other = { mandateHash: "ab".repeat(32), ruleRef: "2" };
    for (const rule of [onChain(other), onChain({ ...other, installState: "incomplete" })]) {
      const r = await cli(create("--yes"), fakeChain([rule]));
      expect(r.code).toBe(1);
      expect(r.err).toContain("This agent already has an active mandate on this account.");
      expect(r.err).toContain("Rule 2");
      expect(r.writes).toEqual([]);
    }
  });

  it("allows a new mandate when the agent's other one has expired or is on another asset", async () => {
    const expired = onChain({
      mandateHash: "ab".repeat(32),
      validUntil: { position: AT.position - 1, unit: "ledger", approxTime: null },
    });
    const elsewhere = onChain({
      mandateHash: "cd".repeat(32),
      asset: { symbol: "EURC", contract: "C".padEnd(56, "A") },
    });
    const r = await cli(create("--yes"), fakeChain([expired, elsewhere]));
    expect(r.code).toBe(0);
  });

  it("refuses the same mandate twice", async () => {
    const r = await cli(create("--yes"), fakeChain([onChain()]));
    expect(r.err).toContain("already installed as rule 1");
    expect(r.writes).toEqual([]);
  });

  it("warns that the chain does not check a start date in the future", async () => {
    mandateFile = await mandateAt("later.json", { ...basic, validFrom: "2026-12-01T00:00:00Z" });
    const r = await cli(create("--yes"));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Warning: the mandate starts on 2026-12-01T00:00:00Z");
  });

  it("refuses before signing when --out holds another file", async () => {
    await writeFile(join(dir, "taken.json"), "{}");
    const r = await cli([
      "mandate",
      "create",
      mandateFile,
      "--owner-file",
      ownerFile,
      "--out",
      join(dir, "taken.json"),
      "--yes",
    ]);
    expect(r.err).toContain("already exists with other content");
    expect(r.writes).toEqual([]);
  });

  it("reports a failed install and keeps no copy", async () => {
    const chain = fakeChain();
    chain.state.install = async () => {
      throw new MandateInstallError(
        "add_policy failed: refused. Rule 4 was removed again.",
        "4",
        true,
      );
    };
    const r = await cli(create("--yes"), chain);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the mandate was not installed: add_policy failed");
    expect(r.err).toContain("Rule 4 was removed again");
    expect(r.err).toContain("Nothing this install sent is left on the chain.");
    await expect(readFile(join(dir, "out", "m.json"))).rejects.toThrow();
  });

  it("warns when a rule may be left, and says how to remove it", async () => {
    const chain = fakeChain();
    chain.state.install = async () => {
      throw new MandateInstallError(
        "add_policy failed: refused. Removing rule 4 failed too",
        "4",
        false,
      );
    };
    const named = await cli(create("--yes"), chain);
    expect(named.code).toBe(1);
    expect(named.err).toContain(
      "Warning: a rule of this mandate may be on the chain without its period cap.",
    );
    expect(named.err).toContain(
      `Remove it: ambit mandate revoke --network ${NETWORK} --account ${basic.account} --rule 4 (with --owner or --owner-file)`,
    );

    chain.state.install = async () => {
      throw new MandateInstallError(
        "add_context_rule failed: the chain could not be read",
        null,
        false,
      );
    };
    const unknown = await cli(create("--yes"), chain);
    expect(unknown.err).toContain(
      `ambit mandate list --network ${NETWORK} --account ${basic.account}`,
    );
    expect(unknown.err).toContain(
      `ambit mandate prune --network ${NETWORK} --account ${basic.account}`,
    );
  });
});

describe("owner key", () => {
  const create = (...owner: string[]) => [
    "mandate",
    "create",
    mandateFile,
    "--out",
    join(dir, "m.json"),
    "--yes",
    ...owner,
  ];

  it("reads a named identity from the chain's key store", async () => {
    const r = await cli(create("--owner", "alice"));
    expect(r.code).toBe(0);
    expect(r.identityCalls).toEqual(["alice"]);
    expect(r.writes[0]?.owner).toBe(OWNER.address);
  });

  it("refuses a name that could pass as an option", async () => {
    const r = await cli(create("--owner=-rf"));
    expect(r.err).toContain("not an identity name");
    expect(r.identityCalls).toEqual([]);
  });

  it("needs exactly one source", async () => {
    expect((await cli(create())).err).toContain("pass --owner <name> or --owner-file <path>");
    const both = await cli(create("--owner", "alice", "--owner-file", ownerFile));
    expect(both.code).not.toBe(0);
    expect(both.err).toContain("cannot be used with option '--owner-file");
  });

  it("does not repeat a bad secret back", async () => {
    await writeFile(ownerFile, "not-a-secret-value");
    const r = await cli(create("--owner-file", ownerFile));
    expect(r.err).toContain("does not hold a secret key for stellar:testnet");
    expect(r.err).not.toContain("not-a-secret-value");
  });

  it("warns about a key file others can read", async () => {
    await chmod(ownerFile, 0o644);
    const r = await cli(create("--owner-file", ownerFile));
    expect(r.err).toContain("other users of this machine can read");
  });
});

describe("mandate show", () => {
  it("finds the rule by the file's hash", async () => {
    const r = await cli(["mandate", "show", mandateFile], fakeChain([onChain()]));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Rule          1 on ${basic.account}`);
    expect(r.out).toContain(`${HASH} (matches the file)`);
    expect(r.out).toContain("at most 100 USDC per day (17280 ledgers), 3 USDC spent");
    // The file is the one installed, so its end is the one the owner asked for.
    expect(r.out).toContain(`Valid until   ${basic.validUntil} as in the file, ledger 1001000`);
  });

  it("names a period cap by its length when it is no mandate period", async () => {
    const odd = onChain();
    if (odd.period) odd.period = { ...odd.period, length: 1000, mandatePeriod: undefined };
    const r = await cli(["mandate", "show", mandateFile], fakeChain([odd]));
    expect(r.out).toContain("at most 100 USDC per 1000 ledgers");
  });

  it("says so when no rule holds the mandate", async () => {
    const r = await cli(["mandate", "show", mandateFile], fakeChain([]));
    expect(r.code).toBe(1);
    expect(r.err).toContain(`no rule on ${basic.account} holds this mandate (hash ${HASH})`);
  });

  it("compares a named rule with the file", async () => {
    const other = onChain({ mandateHash: "ab".repeat(32), installState: "incomplete" });
    const r = await cli(["mandate", "show", mandateFile, "--rule", "1"], fakeChain([other]));
    expect(r.out).toContain(`does NOT match the file, whose hash is ${HASH}`);
    expect(r.out).toContain("incomplete: the period cap is missing");
  });

  it("says how to remove a mandate that has expired", async () => {
    const expired = onChain({
      validUntil: { position: AT.position, unit: "ledger", approxTime: null },
    });
    const r = await cli(["mandate", "show", mandateFile], fakeChain([expired]));
    expect(r.code).toBe(0);
    expect(r.out).toContain("ledger 1000000 (expired)");
    expect(r.out).toContain("This mandate has expired");
    expect(r.out).toContain(
      `Remove it: ambit mandate revoke --network ${NETWORK} --account ${basic.account} --rule 1`,
    );
    expect(r.out).toContain(`ambit mandate prune --network ${NETWORK} --account ${basic.account}`);
    const active = await cli(["mandate", "show", mandateFile], fakeChain([onChain()]));
    expect(active.out).not.toContain("has expired");
  });

  it("reads a rule without the file", async () => {
    const args = ["mandate", "show", "--account", basic.account, "--rule", "1"];
    expect((await cli(args, fakeChain([onChain()]))).err).toContain("pass --network <id>");
    const r = await cli([...args, "--network", NETWORK], fakeChain([onChain()]));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Hash          ${HASH}\n`);
    // No file: the end is the chain's position, and an estimate of its time to the minute.
    expect(r.out).toContain("Valid until   about 2026-11-20T01:23Z, ledger 1001000");
  });
});

describe("mandate revoke", () => {
  const owner = () => ["--owner-file", ownerFile];

  it("removes the rule that holds the file's mandate", async () => {
    const r = await cli(
      ["mandate", "revoke", mandateFile, ...owner(), "-y"],
      fakeChain([onChain()]),
    );
    expect(r.code).toBe(0);
    expect(r.writes).toEqual([{ fn: "revoke", owner: OWNER.address, args: [basic.account, "1"] }]);
    expect(r.out).toContain("Revoked rule 1");
  });

  it("works from the account and rule alone", async () => {
    const r = await cli(
      ["mandate", "revoke", "--network", NETWORK, "--account", basic.account, "--rule", "1"].concat(
        owner(),
        ["--yes"],
      ),
      fakeChain([onChain()]),
    );
    expect(r.code).toBe(0);
    expect(r.writes[0]?.args).toEqual([basic.account, "1"]);
  });

  it("refuses a named rule that holds another mandate than the file", async () => {
    const other = onChain({ mandateHash: "ab".repeat(32) });
    const r = await cli(
      ["mandate", "revoke", mandateFile, "--rule", "1", ...owner(), "--yes"],
      fakeChain([other]),
    );
    expect(r.err).toContain("holds another mandate");
    expect(r.writes).toEqual([]);
  });

  it("refuses a rule that is not a mandate", async () => {
    const r = await cli(
      ["mandate", "revoke", mandateFile, "--rule", "0", ...owner(), "--yes"],
      fakeChain([onChain()]),
    );
    expect(r.err).toContain("rule 0 on");
    expect(r.writes).toEqual([]);
  });

  it("still revokes a rule on an asset the config does not list", async () => {
    const chain = fakeChain();
    chain.state.read = async (account, ref) => {
      throw new UnsupportedAsset(account, ref, "C".padEnd(56, "B"));
    };
    const r = await cli(
      ["mandate", "revoke", mandateFile, "--rule", "3", ...owner(), "--yes"],
      chain,
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("its details cannot be shown");
    expect(r.writes[0]?.args).toEqual([basic.account, "3"]);
  });

  it("revokes by its file a mandate whose asset the config no longer lists", async () => {
    const chain = unlisted();
    const r = await cli(["mandate", "revoke", mandateFile, ...owner(), "--yes"], chain);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Rule 3 on ${basic.account} is on ${OLD_ASSET}`);
    expect(r.writes[0]?.args).toEqual([basic.account, "3"]);
  });

  it("asks before revoking", async () => {
    const r = await cli(["mandate", "revoke", mandateFile, ...owner()], fakeChain([onChain()]), {
      interactive: true,
      answers: [""],
    });
    expect(r.questions).toEqual(["Revoke this mandate? [y/N] "]);
    expect(r.writes).toEqual([]);
  });
});

describe("mandate export --ap2", () => {
  it("maps the overlapping fields and keeps the rest under ambit", async () => {
    const r = await cli(["mandate", "export", mandateFile, "--ap2"]);
    expect(r.code).toBe(0);
    const ap2 = JSON.parse(r.out) as Record<string, unknown>;
    expect(ap2).toMatchObject({
      natural_language_description: basic.description,
      merchants: basic.payees,
      intent_expiry: basic.validUntil,
      ambit: { mandateHash: HASH, limits: basic.limits, validFrom: basic.validFrom },
    });
  });

  it("exports an expired mandate but not an invalid one", async () => {
    const old = await mandateAt("old.json", {
      ...basic,
      validFrom: "2020-01-01T00:00:00Z",
      validUntil: "2020-02-01T00:00:00Z",
    });
    expect((await cli(["mandate", "export", old, "--ap2"])).code).toBe(0);
    const bad = await mandateAt("bad.json", { ...basic, payees: [basic.account] });
    const r = await cli(["mandate", "export", bad, "--ap2"]);
    expect(r.err).toContain("The account cannot pay itself.");
  });

  it("needs a format", async () => {
    const r = await cli(["mandate", "export", mandateFile]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("--ap2");
  });
});

describe("check", () => {
  const check = (...extra: string[]) => [
    "check",
    mandateFile,
    "--to",
    basic.payees[0] as string,
    ...extra,
  ];

  it("allows a payment inside the mandate and says what is left", async () => {
    const r = await cli(check("--amount", "5"), fakeChain([onChain()]));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Rule          1 on ${basic.account} (stellar:testnet)`);
    expect(r.out).toContain("Result        allowed");
    expect(r.out).toContain("Allowed: 5 USDC");
    expect(r.out).toContain(
      `Remaining     at most 20 USDC per payment, 97 USDC left in this period, more frees up at ledger ${AT.position + 500}`,
    );
    expect(r.writes).toEqual([]);
  });

  it("refuses with the reason and exits 1", async () => {
    const r = await cli(check("--amount", "20.0000001"), fakeChain([onChain()]));
    expect(r.code).toBe(1);
    expect(r.out).toContain("refused: amountAboveCap");
    expect(r.out).toContain("at most 20 USDC per payment.");
    expect(r.err).toBe("");
  });

  it("answers ruleNotFound when no rule holds the mandate", async () => {
    const r = await cli(check("--amount", "1"), fakeChain([]));
    expect(r.code).toBe(1);
    expect(r.out).toContain("Rule          none");
    expect(r.out).toContain("refused: ruleNotFound");
    expect(r.out).toContain("Remaining     none: there is no mandate rule to pay with");
  });

  it("checks the ledger after the last closed one", async () => {
    const ending = onChain({
      validUntil: { position: AT.position, unit: "ledger", approxTime: null },
    });
    const r = await cli(check("--amount", "1"), fakeChain([ending]));
    expect(r.out).toContain("refused: expired");
  });

  it("computes the period window at the ledger after the last closed one", async () => {
    // The whole cap was paid at a ledger that is still in the window at the last closed ledger,
    // but leaves it in the next one, where the payment runs. The chain accepts it there.
    const length = 17280;
    const full = onChain({
      period: {
        limit: 100n * UNIT,
        length,
        lengthUnit: "ledger",
        history: [{ amount: 100n * UNIT, position: AT.position + 1 - length }],
        maxPayments: 815,
      },
    });
    const r = await cli(check("--amount", "20"), fakeChain([full]));
    expect(r.out).toContain("Result        allowed");
    expect(r.out).toContain("100 USDC left in this period");

    const show = await cli(["mandate", "show", mandateFile], fakeChain([full]));
    expect(show.out).toContain("0 USDC spent in the current window");
  });

  it("refuses an incomplete mandate, an out-of-date file and another asset", async () => {
    const incomplete = onChain({ period: null, installState: "incomplete" });
    expect((await cli(check("--amount", "1"), fakeChain([incomplete]))).out).toContain(
      "refused: incomplete",
    );
    const other = onChain({ mandateHash: "ab".repeat(32) });
    expect((await cli(check("--amount", "1", "--rule", "1"), fakeChain([other]))).out).toContain(
      "refused: hashMismatch",
    );
    expect(
      (await cli(check("--amount", "1", "--asset", "C-OTHER"), fakeChain([onChain()]))).out,
    ).toContain("refused: assetMismatch");
  });

  it("refuses an amount the asset cannot hold", async () => {
    const r = await cli(check("--amount", "0.00000001"), fakeChain([onChain()]));
    expect(r.code).toBe(1);
    expect(r.err).toContain("not an amount of USDC (at most 7 decimals)");
  });
});

describe("mandate list", () => {
  const expired = onChain({
    ruleRef: "2",
    mandateHash: "ab".repeat(32),
    validUntil: { position: AT.position - 10, unit: "ledger", approxTime: "2026-11-19T23:59:10Z" },
  });
  const incomplete = onChain({
    ruleRef: "3",
    mandateHash: "cd".repeat(32),
    period: null,
    installState: "incomplete",
  });
  const list = (...extra: string[]) => [
    "mandate",
    "list",
    "--network",
    NETWORK,
    "--account",
    basic.account,
    ...extra,
  ];

  it("lists every mandate on the account with its state, and how to remove the stale ones", async () => {
    const r = await cli(list(), fakeChain([onChain(), expired, incomplete]));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`3 mandates on ${basic.account} (${NETWORK}):`);
    expect(r.out).toMatch(/Rule\s+State\s+Asset\s+Ends\s+Agent\s+Hash/);
    expect(r.out).toMatch(/\n {2}1 +active +USDC +about 2026-11-20T01:23Z/);
    expect(r.out).toMatch(/\n {2}2 +expired +USDC +about 2026-11-19T23:59Z/);
    expect(r.out).toMatch(/\n {2}3 +incomplete +USDC/);
    expect(r.out).toContain(HASH.slice(0, 16));
    expect(r.out).toContain(
      `Remove the expired and incomplete ones: ambit mandate prune --network ${NETWORK} --account ${basic.account}`,
    );
    expect(r.writes).toEqual([]);
  });

  it("lists only the expired ones with --expired", async () => {
    const r = await cli(list("--expired"), fakeChain([onChain(), expired, incomplete]));
    expect(r.out).toContain(`1 expired mandate on ${basic.account}`);
    expect(r.out).toMatch(/\n {2}2 +expired/);
    expect(r.out).not.toMatch(/\n {2}1 +active/);
    const none = await cli(list("--expired"), fakeChain([onChain()]));
    expect(none.out).toBe(`No expired mandates on ${basic.account} (${NETWORK}).`);
  });

  it("takes the account and network from a mandate file", async () => {
    const r = await cli(["mandate", "list", mandateFile], fakeChain([onChain()]));
    expect(r.out).toContain(`1 mandate on ${basic.account} (${NETWORK}):`);
    expect(r.out).not.toContain("prune");
    expect((await cli(["mandate", "list"])).err).toContain("pass a mandate file, or --account");
  });

  it("says which rule it cannot read and how to revoke it", async () => {
    const r = await cli(list(), unlisted());
    expect(r.code).toBe(1);
    expect(r.err).toContain("the mandates cannot be listed");
    expect(r.err).toContain(`--account ${basic.account} --rule 3`);
  });
});

describe("mandate prune", () => {
  const ended = (ruleRef: string) =>
    onChain({
      ruleRef,
      mandateHash: ruleRef.repeat(64).slice(0, 64),
      validUntil: { position: AT.position, unit: "ledger", approxTime: null },
    });
  const incomplete = onChain({ ruleRef: "3", period: null, installState: "incomplete" });
  const prune = (...extra: string[]) => [
    "mandate",
    "prune",
    "--network",
    NETWORK,
    "--account",
    basic.account,
    "--owner-file",
    ownerFile,
    ...extra,
  ];

  it("removes the expired and incomplete mandates, after one question", async () => {
    const chain = fakeChain([onChain(), ended("2"), incomplete]);
    const r = await cli(prune(), chain, { interactive: true, answers: ["y"] });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`To remove from ${basic.account} (${NETWORK}):`);
    expect(r.out).toContain(
      `The owner ${OWNER.address} signs 2 removals and pays the network fees.`,
    );
    expect(r.questions).toEqual(["Remove these 2 mandates? [y/N] "]);
    expect(r.writes.map((w) => w.args)).toEqual([
      [basic.account, "2"],
      [basic.account, "3"],
    ]);
    expect(r.out).toContain("Removed rule 2. Transactions: h2");
    expect(r.out).toContain("Removed rule 3. Transactions: h3");
  });

  it("says when there is nothing to remove, and reads no key", async () => {
    const identities = { stellar: async () => expect.fail("the key was read") };
    const r = await cli(
      ["mandate", "prune", "--network", NETWORK, "--account", basic.account, "--owner", "alice"],
      fakeChain([onChain()]),
      { identities },
    );
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      `Nothing to remove: no expired or incomplete mandates on ${basic.account} (${NETWORK}).`,
    );
  });

  it("signs nothing without an answer", async () => {
    const r = await cli(prune(), fakeChain([ended("2")]));
    expect(r.code).toBe(1);
    expect(r.err).toContain("no terminal to confirm on");
    expect(r.writes).toEqual([]);
  });

  it("goes on past a removal that fails, then says which ones are left", async () => {
    const chain = fakeChain([ended("2"), ended("5"), incomplete]);
    chain.state.revoke = async (_account, ref) => {
      if (ref === "5") throw new Error("remove_context_rule failed: txBadSeq");
      return { txHashes: [`h${ref}`] };
    };
    const r = await cli(prune("--yes"), chain);
    expect(r.code).toBe(1);
    expect(r.writes).toHaveLength(3);
    expect(r.err).toContain("could not remove rule 5: remove_context_rule failed: txBadSeq");
    expect(r.err).toContain("1 of 3 mandates were not removed: rule 5");
    expect(r.err).toContain(
      `ambit mandate revoke --network ${NETWORK} --account ${basic.account} --rule <rule>`,
    );
  });
});

describe("agent keygen", () => {
  it("writes a new secret only the user can read, and prints the signer for the mandate", async () => {
    const out = join(dir, "keys", "agent.key");
    const r = await cli(["agent", "keygen", "--network", NETWORK, "--out", out]);
    expect(r.code).toBe(0);
    const secret = (await readFile(out, "utf8")).trim();
    // The chain package reads the secret back as the key whose public key was printed.
    const publicKey = stellarChain.signerFromSecret(secret).address;
    expect(r.out).toContain(`New agent key for ${NETWORK}: ${publicKey}`);
    expect(r.out).toContain(`"signer": {"type":"ed25519","publicKey":"${publicKey}"}`);
    expect(r.out).not.toContain(secret);
    if (process.platform !== "win32") {
      expect((await stat(out)).mode & 0o777).toBe(0o600);
    }
  });

  it("never writes over an existing file", async () => {
    const out = join(dir, "agent.key");
    await writeFile(out, "keep me");
    const r = await cli(["agent", "keygen", "--network", NETWORK, "--out", out]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("already exists: choose another --out");
    expect(await readFile(out, "utf8")).toBe("keep me");
  });

  it("needs a network whose chain it knows", async () => {
    const r = await cli(["agent", "keygen", "--network", "eip155:1", "--out", join(dir, "k")]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no chain package for eip155:1");
  });
});

describe("nodeDeps", () => {
  it("reads owner identities through each chain package's key store", () => {
    expect(Object.keys(nodeDeps().identities)).toEqual(["stellar"]);
    expect(stellarChain.keyStore?.args("alice")).toEqual(["keys", "show", "alice"]);
  });
});

describe("a mandate on an asset the config does not list", () => {
  it("show and check say why and how to revoke it", async () => {
    for (const args of [
      ["mandate", "show", mandateFile],
      ["check", mandateFile, "--to", basic.payees[0] as string, "--amount", "1"],
    ]) {
      const r = await cli(args, unlisted());
      expect(r.code).toBe(1);
      expect(r.err).toContain(`rule 3 on ${basic.account} is on ${OLD_ASSET}`);
      expect(r.err).toContain("its amounts cannot be read");
      expect(r.err).toContain("its agent may still be able to pay with it");
      expect(r.err).toContain(`ambit mandate revoke ${mandateFile}`);
    }
  });

  it("create names the rule it cannot read and signs nothing", async () => {
    const chain = unlisted();
    const r = await cli(
      ["mandate", "create", mandateFile, "--owner-file", ownerFile, "--yes"],
      chain,
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("cannot be checked for another mandate of this agent");
    expect(r.err).toContain(`--account ${basic.account} --rule 3`);
    expect(r.writes).toEqual([]);
  });
});
