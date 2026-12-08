import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type ChainId,
  chainModuleFor,
  networkAssets,
  networkEntry,
  UnsupportedAsset,
} from "@ambit/core";
import { type Mandate, MESSAGES, mandateHash, validateMandate } from "@ambit/mandate";
import { describeMandate, describeOnChain, isExpired, toAp2 } from "./format.js";
import { CliError, type Deps } from "./io.js";
import { type OwnerOptions, ownerSigner } from "./owner.js";

export type NetworkOptions = { network?: string; config?: string; rpcUrl?: string };
/** A rule named directly, for when the mandate file is lost. */
export type RuleOptions = { account?: string; rule?: string };
type Signing = OwnerOptions & { yes?: boolean };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const readMandateFile = async (file: string) => {
  const text = await readFile(file, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CliError(`${file} is not JSON`);
  }
  if (!isObject(value)) throw new CliError(`${file} is not a mandate`);
  return { text, value };
};

const readConfig = async (opts: NetworkOptions, deps: Deps): Promise<unknown> => {
  const path = opts.config ?? deps.defaultConfig;
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    throw new CliError(`cannot read the network config ${String(path)}: ${(e as Error).message}`);
  }
};

const networkOf = (mandate: Record<string, unknown> | undefined, opts: NetworkOptions): ChainId => {
  const network = opts.network ?? mandate?.network;
  if (typeof network !== "string") {
    throw new CliError(
      mandate ? "the mandate names no network: pass --network" : "pass --network <id>",
    );
  }
  return network;
};

const connect = async (network: ChainId, opts: NetworkOptions, deps: Deps) => {
  const module = chainModuleFor(deps.modules, network);
  const entry = networkEntry(await readConfig(opts, deps), network);
  const adapter = module.createAdapter({
    network,
    entry,
    ...(opts.rpcUrl ? { rpcUrl: opts.rpcUrl } : {}),
  });
  return { network, module, adapter };
};

const confirm = async (question: string, yes: boolean | undefined, deps: Deps) => {
  if (yes) return;
  if (!deps.interactive) {
    throw new CliError("no terminal to confirm on: check the preview, then run again with --yes");
  }
  const answer = (await deps.ask(`${question} [y/N] `)).trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") throw new CliError("cancelled, nothing was signed");
};

const listHashes = (label: string, hashes: string[]) =>
  hashes.length ? `${label}: ${hashes.join(", ")}` : `${label}: none`;

export const createMandate = async (
  file: string,
  opts: NetworkOptions & Signing & { out?: string },
  deps: Deps,
) => {
  const { text, value } = await readMandateFile(file);
  const chain = await connect(networkOf(value, opts), opts, deps);
  // One position for the checks, the preview and the install, so all three agree.
  const at = await chain.adapter.currentPosition();
  const compiled = chain.adapter.compile(value, at);
  if (!compiled.ok) {
    throw new CliError(
      `${file} is not a valid mandate for ${chain.network}`,
      compiled.errors.map((e) => e.message),
    );
  }
  const m = value as Mandate;
  const hash = mandateHash(m);

  const out = opts.out ?? join("mandates", `${m.id}.json`);
  const existingFile = await readFile(out, "utf8").catch(() => null);
  if (existingFile !== null && existingFile !== text) {
    throw new CliError(`${out} already exists with other content: choose another --out`);
  }

  const onChain = await chain.adapter.listMandates(m.account);
  const same = onChain.find((x) => x.mandateHash === hash);
  if (same) {
    throw new CliError(`this mandate is already installed as rule ${same.ruleRef} on ${m.account}`);
  }
  // An incomplete mandate counts: it still lets the agent pay.
  const clash = onChain.find(
    (x) =>
      x.agents.includes(m.agent.signer.publicKey) &&
      x.asset.contract === m.asset.contract &&
      !isExpired(x, at),
  );
  if (clash) {
    throw new CliError(MESSAGES.duplicateAgent, [
      `Rule ${clash.ruleRef} (hash ${clash.mandateHash}) is active for this agent and asset.`,
    ]);
  }

  const owner = await ownerSigner(opts, chain.network, chain.module, deps);
  deps.out(describeMandate(m, hash));
  deps.out("");
  deps.out(`The owner ${owner.address} signs the install and pays the network fees.`);
  if (m.validFrom !== undefined && Date.parse(m.validFrom) > at.time.getTime()) {
    // The chain does not check a start date: the rule applies as soon as it is installed.
    deps.out(
      `Warning: the mandate starts on ${m.validFrom}, but the chain does not check the start ` +
        "date. The agent can pay as soon as the mandate is installed.",
    );
  }
  await confirm("Sign and install this mandate?", opts.yes, deps);

  const result = await chain.adapter.installMandate(compiled.compiled, owner);
  deps.out(`Installed as rule ${result.ruleRef} on ${m.account}.`);
  deps.out(listHashes("Transactions", result.txHashes));
  try {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, text);
  } catch (e) {
    throw new CliError(
      `the mandate is installed, but ${out} could not be written: ${(e as Error).message}`,
      [
        `Keep ${file}: show and revoke find the rule by its hash.`,
        `Without it, use: ambit mandate revoke --network ${chain.network} --account ${m.account} --rule ${result.ruleRef}`,
      ],
    );
  }
  deps.out(`Saved the mandate to ${out}.`);
};

/**
 * The rule the file's hash, or `--rule`, points at, with `mandate` null if there is no such
 * mandate. With `unreadable`, a rule on an asset the config does not list counts as found, without
 * its details.
 */
export const lookup = async (
  file: string | undefined,
  opts: NetworkOptions & RuleOptions,
  deps: Deps,
  unreadable = false,
) => {
  if (file === undefined && (opts.account === undefined || opts.rule === undefined)) {
    throw new CliError("pass a mandate file, or --account and --rule");
  }
  const local = file === undefined ? undefined : (await readMandateFile(file)).value;
  const chain = await connect(networkOf(local, opts), opts, deps);
  const localHash = local === undefined ? undefined : mandateHash(local as Mandate);
  const account = opts.account ?? local?.account;
  if (typeof account !== "string") throw new CliError("the mandate names no account");
  const at = await chain.adapter.currentPosition();
  const found = { chain, at, account, localHash, unreadable: false };

  if (opts.rule !== undefined) {
    try {
      const mandate = await chain.adapter.readMandate(account, opts.rule);
      return { ...found, ruleRef: opts.rule, mandate };
    } catch (e) {
      if (unreadable && e instanceof UnsupportedAsset) {
        return { ...found, ruleRef: opts.rule, mandate: null, unreadable: true };
      }
      throw e;
    }
  }
  const mandate =
    (await chain.adapter.listMandates(account)).find((m) => m.mandateHash === localHash) ?? null;
  return { ...found, ruleRef: mandate?.ruleRef ?? null, mandate };
};

/** `lookup`, for commands that need the rule to exist. */
const locate = async (
  file: string | undefined,
  opts: NetworkOptions & RuleOptions,
  deps: Deps,
  unreadable = false,
) => {
  const found = await lookup(file, opts, deps, unreadable);
  if (found.mandate || found.unreadable) {
    return { ...found, ruleRef: found.ruleRef as string };
  }
  if (opts.rule !== undefined) {
    throw new CliError(`rule ${opts.rule} on ${found.account} does not exist or is not a mandate`);
  }
  throw new CliError(`no rule on ${found.account} holds this mandate (hash ${found.localHash})`, [
    "It was not installed on this account, or it was revoked.",
  ]);
};

export const showMandate = async (
  file: string | undefined,
  opts: NetworkOptions & RuleOptions,
  deps: Deps,
) => {
  const { at, mandate, localHash } = await locate(file, opts, deps);
  if (mandate) deps.out(describeOnChain(mandate, at, localHash));
};

export const revokeMandate = async (
  file: string | undefined,
  opts: NetworkOptions & RuleOptions & Signing,
  deps: Deps,
) => {
  // Revoke is the emergency stop, so a rule whose details cannot be read can still be removed. The
  // adapter checks on its own that the rule is a mandate.
  const { chain, at, account, ruleRef, mandate, localHash } = await locate(file, opts, deps, true);
  if (mandate && localHash !== undefined && mandate.mandateHash !== localHash) {
    throw new CliError(
      `rule ${ruleRef} holds another mandate (hash ${mandate.mandateHash}), not the one in ${file}: refusing to revoke it`,
    );
  }
  const owner = await ownerSigner(opts, chain.network, chain.module, deps);
  deps.out(
    mandate
      ? describeOnChain(mandate, at, localHash)
      : `  Rule ${ruleRef} on ${account} is on an asset the network config does not list, so its details cannot be shown.`,
  );
  deps.out("");
  deps.out(
    `The owner ${owner.address} signs the removal and pays the network fee. ` +
      "The agent can no longer pay with this mandate.",
  );
  await confirm("Revoke this mandate?", opts.yes, deps);
  const { txHashes } = await chain.adapter.revokeMandate(account, ruleRef, owner);
  deps.out(`Revoked rule ${ruleRef} on ${account}.`);
  deps.out(listHashes("Transactions", txHashes));
};

/** No chain access: the file, checked against the network's asset list, in another shape. */
export const exportMandate = async (
  file: string,
  opts: NetworkOptions & { ap2?: boolean; out?: string },
  deps: Deps,
) => {
  const { value } = await readMandateFile(file);
  const network = networkOf(value, opts);
  const assets = networkAssets(networkEntry(await readConfig(opts, deps), network));
  const checked = validateMandate(value, { network, assets, now: new Date() });
  // An expired mandate can still be exported.
  const errors = checked.ok
    ? []
    : checked.errors.filter((e) => e.code !== "expired" && e.code !== "tooFar");
  if (errors.length) {
    throw new CliError(
      `${file} is not a valid mandate for ${network}`,
      errors.map((e) => e.message),
    );
  }
  const m = value as Mandate;
  const json = JSON.stringify(toAp2(m, mandateHash(m)), null, 2);
  if (opts.out === undefined) return deps.out(json);
  await mkdir(dirname(opts.out), { recursive: true });
  await writeFile(opts.out, `${json}\n`);
  deps.out(`Saved to ${opts.out}.`);
};
