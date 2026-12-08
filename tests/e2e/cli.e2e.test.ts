import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mandateHash } from "@ambit/mandate";
import { Keypair } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { network } from "./chain.js";
import { createWorld, UNIT, type World } from "./world.js";

// The built `ambit` binary, as an owner runs it: install a mandate, check a payment, revoke it.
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
  const agent = Keypair.random();

  beforeAll(async () => {
    if (!existsSync(BIN)) throw new Error(`${BIN} is missing. Run \`pnpm build\` first.`);
    w = await createWorld(inject("config"), "Command line");
    dir = mkdtempSync(join(tmpdir(), "ambit-e2e-"));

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
