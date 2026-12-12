import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mandateHash } from "@ambit-xyz/mandate";
import type { CompiledMandate } from "@ambit-xyz/stellar";
import { addr, ambitParams, invoke, sym, u32 } from "@ambit-xyz/stellar/low-level";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { network } from "./chain.js";
import { createWorld, UNIT, type World } from "./world.js";

// The built `ambit` binary, as an owner runs it: make an agent key, install a mandate, check a
// payment, list the account's mandates, prune one left without its period cap, revoke the mandate.
// It gets a config file that names this run's contracts and an owner key file, both temporary.
const BIN = new URL("../../packages/cli/dist/index.js", import.meta.url).pathname;

type Run = { code: number; out: string };
const ambit = (args: string[]) =>
  new Promise<Run>((done) => {
    execFile("node", [BIN, ...args], { timeout: 300_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      done({ code, out: `${stdout}${stderr}` });
    });
  });

describe("ambit command line", () => {
  let w: World;
  let dir = "";
  let file = "";
  let common: string[] = [];
  let mandate: Record<string, unknown> = {};
  let agent = Keypair.random();
  let keygen: Run = { code: -1, out: "" };

  beforeAll(async () => {
    if (!existsSync(BIN)) throw new Error(`${BIN} is missing. Run \`pnpm build\` first.`);
    w = await createWorld(inject("config"), "Command line");
    dir = mkdtempSync(join(tmpdir(), "ambit-e2e-"));

    // The mandate's agent key comes from the CLI.
    const keyFile = join(dir, "agent.key");
    keygen = await ambit(["agent", "keygen", "--network", network, "--out", keyFile]);
    if (keygen.code !== 0) throw new Error(keygen.out);
    agent = Keypair.fromSecret(readFileSync(keyFile, "utf8").trim());

    const { assets, ...rest } = w.config;
    const config = join(dir, "networks.json");
    writeFileSync(
      config,
      JSON.stringify({
        [network]: {
          ...rest,
          assets: Object.fromEntries(
            assets.map((a) => [a.symbol, { contract: a.contract, decimals: a.decimals }]),
          ),
        },
      }),
    );
    const owner = join(dir, "owner.key");
    writeFileSync(owner, `${w.owner.secret()}\n`, { mode: 0o600 });
    common = ["--config", config];

    // A second agent, so it does not clash with the world's own mandate.
    mandate = {
      ...w.mandate,
      id: "e2e-cli",
      agent: { label: "cli-agent", signer: { type: "ed25519", publicKey: agent.publicKey() } },
      description: "Installed by the ambit binary",
    };
    file = join(dir, "mandate.json");
    writeFileSync(file, JSON.stringify(mandate, null, 2));
    common.push("--owner-file", owner);
  });
  afterAll(() => {
    w?.report();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const ruleOf = async () =>
    (await w.adapter.listMandates(w.account)).find(
      (m) => m.mandateHash === mandateHash(mandate as never),
    );

  it("makes the agent key, and prints only its public half", () => {
    expect(keygen.out).toContain(`New agent key for ${network}: ${agent.publicKey()}`);
    expect(keygen.out).not.toContain(agent.secret());
  });

  it("installs a mandate", async () => {
    const run = await ambit(["mandate", "create", file, ...common, "--yes", "--out", file]);
    expect(run.code, run.out).toBe(0);
    const rule = await ruleOf();
    expect(rule?.installState).toBe("complete");
    w.note(`\`ambit mandate create\` installed rule ${rule?.ruleRef}`);
  });

  it("checks payments against it, and the agent can pay", async () => {
    const config = common.slice(0, 2);
    const allowed = await ambit(["check", file, "--to", w.payee, "--amount", "1", ...config]);
    expect(allowed.code, allowed.out).toBe(0);
    expect(allowed.out).toContain("allowed");

    const tooMuch = await ambit(["check", file, "--to", w.payee, "--amount", "11", ...config]);
    expect(tooMuch.code, tooMuch.out).toBe(1);
    expect(tooMuch.out).toContain("refused: amountAboveCap");

    const ruleId = Number((await ruleOf())?.ruleRef);
    const paid = await w.run({ ...w.transfer(1n * UNIT), key: agent, ruleIds: [ruleId] });
    expect(paid.ok).toBe(true);
    if (paid.ok) w.note("the CLI mandate's agent paid 1 E2E", paid.hash);
  });

  it("lists the account's mandates, and prunes one left without its period cap", async () => {
    // What a failed install leaves when its cleanup fails too: the rule with ambit-policy only.
    const other = {
      ...mandate,
      id: "e2e-cli-incomplete",
      agent: {
        label: "incomplete",
        signer: { type: "ed25519", publicKey: Keypair.random().publicKey() },
      },
    };
    const compiled = w.adapter.compile(other, await w.adapter.currentPosition());
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
    const c = compiled.compiled as CompiledMandate;
    const added = await invoke({
      network,
      config: w.config,
      source: w.owner,
      contract: w.account,
      fn: "add_context_rule",
      args: [
        xdr.ScVal.scvVec([sym("CallContract"), addr(c.rule.contextType.contract)]),
        xdr.ScVal.scvString(c.rule.name),
        u32(c.rule.validUntil),
        xdr.ScVal.scvVec(
          c.rule.signers.map((s) =>
            xdr.ScVal.scvVec([
              sym("External"),
              addr(s.verifier),
              xdr.ScVal.scvBytes(Buffer.from(s.publicKey)),
            ]),
          ),
        ),
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: addr(c.rule.policies[0] as string),
            val: ambitParams({
              mandateHash: Buffer.from(c.ambitPolicyParams.mandateHash),
              maxPerPayment: c.ambitPolicyParams.maxPerPayment,
              payees: c.ambitPolicyParams.payees,
            }),
          }),
        ]),
      ],
      signer: w.asOwner,
    });
    if (!added.ok) throw new Error(`add_context_rule: ${added.error}`);
    const incomplete = String((added.returnValue as { id: number }).id);
    w.note(`owner added rule ${incomplete} without its spending limit`, added.hash);

    const account = ["--network", network, "--account", w.account, ...common.slice(0, 2)];
    const listed = await ambit(["mandate", "list", ...account]);
    expect(listed.code, listed.out).toBe(0);
    expect(listed.out).toMatch(new RegExp(`\\n {2}${incomplete} +incomplete `));
    const mine = (await ruleOf())?.ruleRef;
    expect(listed.out).toMatch(new RegExp(`\\n {2}${mine} +active `));

    const pruned = await ambit(["mandate", "prune", ...account, ...common.slice(2), "--yes"]);
    expect(pruned.code, pruned.out).toBe(0);
    expect(pruned.out).toContain(`Removed rule ${incomplete}.`);
    expect(pruned.out).not.toContain(`Removed rule ${mine}.`);
    const left = await w.adapter.listMandates(w.account);
    expect(left.map((m) => m.ruleRef)).not.toContain(incomplete);
    expect(left.map((m) => m.ruleRef)).toContain(mine);
    w.note(`\`ambit mandate prune\` removed rule ${incomplete} and kept rule ${mine}`);
  });

  it("revokes it", async () => {
    const run = await ambit(["mandate", "revoke", file, ...common, "--yes"]);
    expect(run.code, run.out).toBe(0);
    expect(await ruleOf()).toBeUndefined();
    w.note("`ambit mandate revoke` removed it");

    const after = await ambit([
      "check",
      file,
      "--to",
      w.payee,
      "--amount",
      "1",
      ...common.slice(0, 2),
    ]);
    expect(after.code, after.out).toBe(1);
    expect(after.out).toContain("refused: ruleNotFound");
  });
});
