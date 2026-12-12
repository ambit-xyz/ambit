import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  accountMandates,
  type ChainId,
  chainModuleFor,
  type FoundMandate,
  findOnChain,
  type InstallResult,
  installPlan,
  isObject,
  MandateInstallError,
  type MandateQuery,
  networkAssets,
  networkEntry,
  prepareCreate,
  preparePrune,
  prepareRevoke,
  prunePlan,
  revokePlan,
  UnsupportedAsset,
} from "@ambit-xyz/core";
import { type Mandate, MESSAGES, mandateHash, validateMandate } from "@ambit-xyz/mandate";
import { describeMandate, describeOnChain, listOnChain, toAp2 } from "./format.js";
import { CliError, type Deps } from "./io.js";
import { type OwnerOptions, ownerSigner } from "./owner.js";

export type NetworkOptions = { network?: string; config?: string; rpcUrl?: string };
/** A rule named directly, for when the mandate file is lost. */
export type RuleOptions = { account?: string; rule?: string };
export type Signing = OwnerOptions & { yes?: boolean };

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

export const networkOf = (
  mandate: Record<string, unknown> | undefined,
  opts: NetworkOptions,
): ChainId => {
  const network = opts.network ?? mandate?.network;
  if (typeof network !== "string") {
    throw new CliError(
      mandate ? "the mandate names no network: pass --network" : "pass --network <id>",
    );
  }
  return network;
};

export const connect = async (network: ChainId, opts: NetworkOptions, deps: Deps) => {
  const module = chainModuleFor(deps.modules, network);
  const entry = networkEntry(await readConfig(opts, deps), network);
  const adapter = module.createAdapter({
    network,
    entry,
    ...(opts.rpcUrl ? { rpcUrl: opts.rpcUrl } : {}),
  });
  return { network, module, adapter };
};

export const confirm = async (question: string, yes: boolean | undefined, deps: Deps) => {
  if (yes) return;
  if (!deps.interactive) {
    throw new CliError("no terminal to confirm on: check the preview, then run again with --yes");
  }
  const answer = (await deps.ask(`${question} [y/N] `)).trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") throw new CliError("cancelled, nothing was signed");
};

export const listHashes = (label: string, hashes: string[]) =>
  hashes.length ? `${label}: ${hashes.join(", ")}` : `${label}: none`;

/**
 * A rule on an asset the network config does not list. Its amounts cannot be read, but it is
 * still on the chain, and revoke does not need them. `why` says what the command could not do,
 * `revoke` how to name the rule to `ambit mandate revoke`.
 */
const unlistedAsset = (e: UnsupportedAsset, network: ChainId, why: string, revoke: string) =>
  new CliError(
    `rule ${e.ruleRef} on ${e.account} is on ${e.contract}, an asset the ${network} config does not list: ${why}`,
    [
      "The rule is still on the chain, and its agent may still be able to pay with it.",
      `To remove it: ambit mandate revoke ${revoke} (with --owner or --owner-file)`,
      `To read it, add the asset to the assets of ${network} in the network config.`,
    ],
  );

const ruleArgs = (network: ChainId, account: string, ruleRef: string) =>
  `--network ${network} --account ${account} --rule ${ruleRef}`;

const accountArgs = (network: ChainId, account: string) =>
  `--network ${network} --account ${account}`;

const WITH_OWNER = "(with --owner or --owner-file)";

/** A failed install, with what it left on the chain and how to remove that. */
const installFailed = (e: MandateInstallError, network: ChainId, account: string) => {
  const message = `the mandate was not installed: ${e.message}`;
  if (e.rolledBack)
    return new CliError(message, ["Nothing this install sent is left on the chain."]);
  return new CliError(message, [
    "Warning: a rule of this mandate may be on the chain without its period cap. Its agent can " +
      "pay with no period cap until the rule is removed.",
    ...(e.ruleRef === null
      ? [
          `See what is there: ambit mandate list ${accountArgs(network, account)}`,
          `Remove it: ambit mandate prune ${accountArgs(network, account)} ${WITH_OWNER}`,
        ]
      : [`Remove it: ambit mandate revoke ${ruleArgs(network, account, e.ruleRef)} ${WITH_OWNER}`]),
  ]);
};

/**
 * A core call that reads the account's mandates, with a rule on an asset the config does not list
 * turned into a message. `why` says what the command could not do.
 */
const readingAll = async <T>(read: Promise<T>, network: ChainId, why: string): Promise<T> => {
  try {
    return await read;
  } catch (e) {
    if (!(e instanceof UnsupportedAsset)) throw e;
    throw unlistedAsset(e, network, why, ruleArgs(network, e.account, e.ruleRef));
  }
};

export const createMandate = async (
  file: string,
  opts: NetworkOptions & Signing & { out?: string },
  deps: Deps,
) => {
  const { text, value } = await readMandateFile(file);
  const chain = await connect(networkOf(value, opts), opts, deps);
  const checked = await readingAll(
    prepareCreate(chain.adapter, value),
    chain.network,
    "it cannot be checked for another mandate of this agent, so nothing was signed",
  );
  if (!checked.ok) {
    if (checked.reason === "invalid") {
      throw new CliError(
        `${file} is not a valid mandate for ${chain.network}`,
        checked.errors.map((e) => e.message),
      );
    }
    if (checked.reason === "alreadyInstalled") {
      throw new CliError(
        `this mandate is already installed as rule ${checked.ruleRef} on ${(value as Mandate).account}`,
      );
    }
    const { clash } = checked;
    throw new CliError(MESSAGES.duplicateAgent, [
      `Rule ${clash.ruleRef} (hash ${clash.mandateHash}) is active for this agent and asset.`,
    ]);
  }
  const { plan } = checked;
  const m = plan.mandate;

  const out = opts.out ?? join("mandates", `${m.id}.json`);
  const existingFile = await readFile(out, "utf8").catch(() => null);
  if (existingFile !== null && existingFile !== text) {
    throw new CliError(`${out} already exists with other content: choose another --out`);
  }

  const owner = await ownerSigner(opts, chain.network, chain.module, deps);
  deps.out(describeMandate(m, plan.mandateHash));
  deps.out("");
  deps.out(`The owner ${owner.address} signs the install and pays the network fees.`);
  if (plan.startsLater) {
    deps.out(
      `Warning: the mandate starts on ${m.validFrom}, but the chain does not check the start ` +
        "date. The agent can pay as soon as the mandate is installed.",
    );
  }
  await confirm("Sign and install this mandate?", opts.yes, deps);

  let result: InstallResult;
  try {
    result = await installPlan(plan, owner);
  } catch (e) {
    if (e instanceof MandateInstallError) throw installFailed(e, chain.network, m.account);
    throw e;
  }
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
 * The mandate a command names: the file's hash, or `--account` and `--rule` when the file is lost,
 * and the chain it is on.
 */
export const queryOf = async (
  file: string | undefined,
  opts: NetworkOptions & RuleOptions,
  deps: Deps,
) => {
  if (file === undefined && (opts.account === undefined || opts.rule === undefined)) {
    throw new CliError("pass a mandate file, or --account and --rule");
  }
  const local = file === undefined ? undefined : (await readMandateFile(file)).value;
  const chain = await connect(networkOf(local, opts), opts, deps);
  const localHash = local === undefined ? undefined : mandateHash(local as Mandate);
  const account = opts.account ?? local?.account;
  if (typeof account !== "string") throw new CliError("the mandate names no account");
  const query: MandateQuery = {
    account,
    ...(opts.rule === undefined ? {} : { ruleRef: opts.rule }),
    ...(localHash === undefined ? {} : { mandateHash: localHash }),
  };
  // What the owner asked for. The chain holds the end as a position, only roughly a time.
  const fileEnd = typeof local?.validUntil === "string" ? local.validUntil : undefined;
  return { chain, query, localHash, fileEnd };
};

/**
 * A core call that reads one mandate, with a rule on an asset the config does not list turned into
 * a message that says how to revoke it.
 */
export const readingOne = async <T>(
  read: Promise<T>,
  network: ChainId,
  file: string | undefined,
): Promise<T> => {
  try {
    return await read;
  } catch (e) {
    if (!(e instanceof UnsupportedAsset)) throw e;
    throw unlistedAsset(
      e,
      network,
      "its amounts cannot be read",
      file ?? ruleArgs(network, e.account, e.ruleRef),
    );
  }
};

/** Why no mandate was found, for a rule named directly or for the file's hash. */
const notFound = (found: FoundMandate, opts: RuleOptions, localHash: string | undefined) =>
  opts.rule !== undefined
    ? new CliError(`rule ${opts.rule} on ${found.account} does not exist or is not a mandate`)
    : new CliError(`no rule on ${found.account} holds this mandate (hash ${localHash})`, [
        "It was not installed on this account, or it was revoked.",
      ]);

export const showMandate = async (
  file: string | undefined,
  opts: NetworkOptions & RuleOptions,
  deps: Deps,
) => {
  const { chain, query, localHash, fileEnd } = await queryOf(file, opts, deps);
  const found = await readingOne(findOnChain(chain.adapter, query), chain.network, file);
  const { mandate, ruleRef } = found;
  if (!mandate || ruleRef === null) throw notFound(found, opts, localHash);
  deps.out(describeOnChain(mandate, found.at, localHash, fileEnd));
  if (found.expired) {
    deps.out("");
    deps.out(
      "This mandate has expired: its agent can no longer pay with it, but its rule stays on the " +
        "account until the owner removes it.",
    );
    deps.out(
      `Remove it: ambit mandate revoke ${ruleArgs(chain.network, found.account, ruleRef)} ${WITH_OWNER}`,
    );
    deps.out(
      `Remove every expired mandate of the account: ambit mandate prune ${accountArgs(chain.network, found.account)} ${WITH_OWNER}`,
    );
  }
};

/** The account a command is about, from `--account` or the file, and its chain. */
const accountOf = async (
  file: string | undefined,
  opts: NetworkOptions & { account?: string },
  deps: Deps,
) => {
  if (file === undefined && opts.account === undefined) {
    throw new CliError("pass a mandate file, or --account");
  }
  const local = file === undefined ? undefined : (await readMandateFile(file)).value;
  const chain = await connect(networkOf(local, opts), opts, deps);
  const account = opts.account ?? local?.account;
  if (typeof account !== "string") throw new CliError("the mandate names no account");
  return { chain, account };
};

export const listMandates = async (
  file: string | undefined,
  opts: NetworkOptions & { account?: string; expired?: boolean },
  deps: Deps,
) => {
  const { chain, account } = await accountOf(file, opts, deps);
  const { at, mandates, prunable } = await readingAll(
    accountMandates(chain.adapter, account, { expiredOnly: opts.expired === true }),
    chain.network,
    "the mandates cannot be listed",
  );
  const where = `on ${account} (${chain.network})`;
  if (mandates.length === 0) {
    deps.out(`No ${opts.expired ? "expired " : ""}mandates ${where}.`);
    return;
  }
  deps.out(
    `${mandates.length} ${opts.expired ? "expired " : ""}mandate${mandates.length === 1 ? "" : "s"} ${where}:`,
  );
  deps.out(listOnChain(mandates, at));
  deps.out("");
  deps.out(`Details of one: ambit mandate show ${ruleArgs(chain.network, account, "<rule>")}`);
  if (prunable.length > 0) {
    deps.out(
      `Remove the expired and incomplete ones: ambit mandate prune ${accountArgs(chain.network, account)} ${WITH_OWNER}`,
    );
  }
};

/**
 * Removes every mandate of the account that has expired or is missing its period cap, one
 * transaction each, after one question. A removal that fails does not stop the others.
 */
export const pruneMandates = async (
  file: string | undefined,
  opts: NetworkOptions & { account?: string } & Signing,
  deps: Deps,
) => {
  const { chain, account } = await accountOf(file, opts, deps);
  const plan = await readingAll(
    preparePrune(chain.adapter, account),
    chain.network,
    "the mandates cannot be listed, so nothing was signed",
  );
  const n = plan.mandates.length;
  if (n === 0) {
    deps.out(
      `Nothing to remove: no expired or incomplete mandates on ${account} (${chain.network}).`,
    );
    return;
  }
  const owner = await ownerSigner(opts, chain.network, chain.module, deps);
  const these = n === 1 ? "this mandate" : `these ${n} mandates`;
  deps.out(`To remove from ${account} (${chain.network}):`);
  deps.out(listOnChain(plan.mandates, plan.at));
  deps.out("");
  deps.out(
    `The owner ${owner.address} signs ${n === 1 ? "the removal" : `${n} removals`} and pays the ` +
      `network fees. The agents can no longer pay with ${these}.`,
  );
  await confirm(`Remove ${these}?`, opts.yes, deps);

  const outcomes = await prunePlan(plan, owner, (o) =>
    o.ok
      ? deps.out(`Removed rule ${o.ruleRef}. ${listHashes("Transactions", o.txHashes)}`)
      : deps.err(`could not remove rule ${o.ruleRef}: ${o.error.message}`),
  );
  const failed = outcomes.filter((o) => !o.ok).map((o) => o.ruleRef);
  if (failed.length > 0) {
    throw new CliError(
      `${failed.length} of ${n} mandates were not removed: rule ${failed.join(", ")}`,
      [
        `Run the same command again, or remove one with: ambit mandate revoke ${ruleArgs(chain.network, account, "<rule>")} ${WITH_OWNER}`,
      ],
    );
  }
};

export const revokeMandate = async (
  file: string | undefined,
  opts: NetworkOptions & RuleOptions & Signing,
  deps: Deps,
) => {
  const { chain, query, localHash, fileEnd } = await queryOf(file, opts, deps);
  const checked = await prepareRevoke(chain.adapter, query);
  if (!checked.ok) {
    if (checked.reason === "notFound") throw notFound(checked.found, opts, localHash);
    throw new CliError(
      `rule ${checked.ruleRef} holds another mandate (hash ${checked.onChainHash}), not the one in ${file}: refusing to revoke it`,
    );
  }
  const { plan } = checked;
  const { mandate, ruleRef, account, at, unreadable } = plan.found;
  const owner = await ownerSigner(opts, chain.network, chain.module, deps);
  deps.out(
    mandate
      ? describeOnChain(mandate, at, localHash, fileEnd)
      : `  Rule ${ruleRef} on ${account} is on ${unreadable?.contract}, an asset the network config does not list, so its details cannot be shown.`,
  );
  deps.out("");
  deps.out(
    `The owner ${owner.address} signs the removal and pays the network fee. ` +
      "The agent can no longer pay with this mandate.",
  );
  await confirm("Revoke this mandate?", opts.yes, deps);
  const { txHashes } = await revokePlan(plan, owner);
  deps.out(`Revoked rule ${ruleRef} on ${account}.`);
  deps.out(listHashes("Transactions", txHashes));
};

/**
 * No chain access: the file, checked against the network's asset list and its chain's formats, in
 * another shape.
 */
export const exportMandate = async (
  file: string,
  opts: NetworkOptions & { ap2?: boolean; out?: string },
  deps: Deps,
) => {
  const { value } = await readMandateFile(file);
  const network = networkOf(value, opts);
  const assets = networkAssets(networkEntry(await readConfig(opts, deps), network));
  const { profile } = chainModuleFor(deps.modules, network);
  const checked = validateMandate(value, { network, assets, now: new Date(), profile });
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
