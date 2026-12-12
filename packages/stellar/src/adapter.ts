import {
  type ChainAdapter,
  type ChainId,
  type OnChainMandate,
  type OwnerSigner,
  parseChainId,
  type RefusalReason,
  required,
  UnsupportedAccount,
  UnsupportedAsset,
} from "@ambit-xyz/core";
import { xdr } from "@stellar/stellar-sdk";
import { type CompiledMandate, type CompileResult, compile, LEDGER_SECONDS } from "./compile.js";
import { install, type RemoveSteps, removeRule, type Sent } from "./install.js";
import {
  type ContextRule,
  deployAccount,
  getContextRule,
  instanceU32,
} from "./low-level/account.js";
import { type InvokeResult, type InvokeServer, invoke } from "./low-level/auth.js";
import {
  type AmbitConfig,
  ambitParams,
  getAmbitConfig,
  getSpendingLimitData,
  spendingLimitParams,
} from "./low-level/policy.js";
import { ChainReadError, createRpc, type Ledger, type Rpc, rpcServer } from "./low-level/rpc.js";
import { addr, sym, u32 } from "./low-level/scval.js";
import type { StellarNetworkConfig } from "./network.js";
import { toPeriod } from "./window.js";

export type StellarAdapterOptions = {
  /** A `stellar:` CAIP-2 ID. */
  network: ChainId;
  /** The network's entry, from `stellarConfig`. */
  config: StellarNetworkConfig;
  /** Overrides `config.rpcUrl`, for example a private RPC provider. */
  rpcUrl?: string;
};

/** Reasons by the contract that raised the code. */
const REFUSALS: Record<
  "account" | "ambitPolicy" | "spendingLimit" | "asset",
  Record<number, RefusalReason>
> = {
  account: {
    3000: "ruleNotFound",
    // UnvalidatedContext: expired, a call to another contract, or a signer not on the rule. The
    // chain cannot tell them apart.
    3002: "ruleNotApplicable",
    3014: "malformedAuth",
    3016: "notSigner",
  },
  ambitPolicy: {
    9002: "wrongContract",
    9003: "functionNotAllowed",
    9004: "badArgs",
    9005: "fromNotAccount",
    9006: "payeeNotAllowed",
    9007: "amountNotPositive",
    9008: "amountAboveCap",
    9011: "noSigner",
  },
  spendingLimit: {
    3221: "periodCapReached",
    // NotAllowed is also raised for a call that is not `transfer`, but on a mandate rule
    // ambit-policy runs first and refuses those (9003), so here it means no signer.
    3223: "noSigner",
    3224: "periodHistoryFull",
  },
  // The Stellar Asset Contract of a listed asset. The payer is the smart account, a contract, so
  // a missing account or trustline is the payee's.
  asset: {
    6: "payeeCannotReceive",
    10: "insufficientBalance",
    11: "assetFrozen",
    13: "payeeCannotReceive",
  },
};

/** Errors the host raises itself, by type. Only a signature check fails with a crypto error. */
const HOST_REFUSALS: Record<string, RefusalReason> = { crypto: "badSignature" };

/** Sends one call to `account`, authorized by the owner on the Default rule and paid by them. */
export type SendAsOwner = (
  owner: OwnerSigner,
  account: string,
  fn: string,
  args: xdr.ScVal[],
) => Promise<InvokeResult>;

/** What the package's tests replace. Not exported from the package. */
export type AdapterInternals = {
  /** The server writes go through. `stellar` passes the one its reads use. */
  server?: InvokeServer;
  send?: SendAsOwner;
  /** Base delay between attempts to remove a rule; the n-th retry waits n times this. */
  retryDelayMs?: number;
  wait?: (ms: number) => Promise<void>;
};

/** A rule scoped to one contract, as every mandate rule is. */
type MandateRule = ContextRule & { contextType: { kind: "CallContract"; contract: string } };

const RETRY_DELAY_MS = 3000;
const DEFAULT_RULE = 0;

/** At most this many reads at once, so an account with many rules does not flood the RPC. */
const READ_BATCH = 8;

/** The Stellar `ChainAdapter`. Writes are signed and paid by the owner signer passed to them. */
export const stellar = (opts: StellarAdapterOptions): ChainAdapter => {
  // One server for the adapter's reads and writes.
  const server = rpcServer(opts.config, opts.network, opts.rpcUrl);
  const rpc = createRpc(opts.config, opts.network, { server });
  return stellarAdapter(opts.network, opts.config, rpc, { server });
};

const sent = <T>(res: InvokeResult, value: (returned: unknown) => T): Sent<T> =>
  res.ok
    ? { ok: true, hash: res.hash, value: value(res.returnValue) }
    : {
        ok: false,
        error: res.error,
        transient: res.transient,
        maybeApplied: res.maybeApplied,
        ...(res.hash ? { hash: res.hash } : {}),
      };

/**
 * `read` for each item, at most `READ_BATCH` at once, results in order. Stops after the batch in
 * which `done` first holds. The first failure in order is thrown.
 */
const inBatches = async <T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
  done: (results: R[]) => boolean = () => false,
): Promise<R[]> => {
  const results: R[] = [];
  for (let i = 0; i < items.length && !done(results); i += READ_BATCH) {
    for (const outcome of await Promise.allSettled(items.slice(i, i + READ_BATCH).map(read))) {
      if (outcome.status === "rejected") throw outcome.reason;
      results.push(outcome.value);
    }
  }
  return results;
};

/** The arguments of `add_context_rule` for a compiled mandate: the rule with ambit-policy. */
const addRuleArgs = (c: CompiledMandate): xdr.ScVal[] => {
  const [ambitPolicy] = c.rule.policies as [string];
  return [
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
        key: addr(ambitPolicy),
        val: ambitParams({
          mandateHash: Buffer.from(c.ambitPolicyParams.mandateHash),
          maxPerPayment: c.ambitPolicyParams.maxPerPayment,
          payees: c.ambitPolicyParams.payees,
        }),
      }),
    ]),
  ];
};

/** `stellar` over a given RPC. Not exported from the package: tests pass a fake server. */
export const stellarAdapter = (
  network: ChainId,
  config: StellarNetworkConfig,
  rpc: Rpc,
  internals: AdapterInternals = {},
): ChainAdapter => {
  if (parseChainId(network).namespace !== "stellar") {
    throw new Error(`not a Stellar network: ${network}`);
  }
  const field = <T>(value: T | null, name: string) => required(value, name, network);
  const wait = internals.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  const retryDelayMs = internals.retryDelayMs ?? RETRY_DELAY_MS;
  const server = internals.server ? { server: internals.server } : {};
  const send: SendAsOwner =
    internals.send ??
    ((owner, account, fn, args) =>
      invoke({
        network,
        config,
        ...server,
        source: owner,
        contract: account,
        fn,
        args,
        signer: {
          account,
          key: owner,
          verifier: field(config.verifiers.ed25519, "verifiers.ed25519"),
          ruleIds: [DEFAULT_RULE],
        },
      }));

  /** Reads the account's instance and refuses any account code but the configured build. */
  const accountInstance = async (account: string) => {
    const expected = field(config.accountWasmHash, "accountWasmHash");
    let instance: Awaited<ReturnType<Rpc["instance"]>>;
    try {
      instance = await rpc.instance(account);
    } catch (e) {
      if (e instanceof ChainReadError && /not a WASM contract/.test(e.message)) {
        throw new UnsupportedAccount(account, "not a WASM contract");
      }
      throw e;
    }
    if (instance.wasmHash !== expected) {
      throw new UnsupportedAccount(account, `WASM ${instance.wasmHash}`);
    }
    return instance;
  };

  /**
   * Every active rule. Rule IDs only grow and a removed one leaves a gap, and the account has no
   * call that lists rules. Its instance storage keeps the next ID and the number of active rules,
   * so every ID below the first is tried until the second is reached.
   */
  const rulesOf = async (account: string) => {
    const instance = await accountInstance(account);
    const nextId = instanceU32(instance.storage, "NextId");
    const count = instanceU32(instance.storage, "Count");
    const latest = await rpc.latestLedger();
    const read = { minLedger: Math.max(latest.sequence, instance.ledger) };
    const rules: ContextRule[] = [];
    // A few IDs at a time, never more than rules are left to find: an ID holds at most one rule,
    // so no ID past the last rule is read.
    for (let id = 0; id < nextId && rules.length < count; ) {
      const size = Math.min(READ_BATCH, count - rules.length, nextId - id);
      const ids = Array.from({ length: size }, (_, i) => id + i);
      for (const rule of await Promise.all(ids.map((i) => getContextRule(rpc, account, i, read)))) {
        if (rule) rules.push(rule);
      }
      id += size;
    }
    if (rules.length !== count) {
      throw new ChainReadError(
        `found ${rules.length} rules, the account reports ${count}: it changed`,
      );
    }
    return { rules, latest };
  };

  const ruleOf = async (account: string, ruleRef: string) => {
    const latest = await rpc.latestLedger();
    return getContextRule(rpc, account, Number(ruleRef), { minLedger: latest.sequence });
  };

  /**
   * Checks that the rule can be removed, or throws. Only a rule that carries ambit-policy is
   * removed, so the Default rule never is: without a valid rule covering the account itself, the
   * account is locked for good.
   */
  const removable = async (account: string, ruleRef: string) => {
    const id = Number(ruleRef);
    if (!Number.isInteger(id) || id < 0) throw new TypeError(`not a rule ID: ${ruleRef}`);
    await accountInstance(account);
    const rule = await ruleOf(account, ruleRef);
    if (!rule) throw new Error(`rule ${ruleRef} is not on ${account}`);
    const ambitPolicy = field(config.policies.ambitPolicy, "policies.ambitPolicy");
    if (id === DEFAULT_RULE || !rule.policies.includes(ambitPolicy)) {
      throw new Error(`rule ${ruleRef} is not a mandate: refusing to remove it`);
    }
  };

  /** Removing a rule of `account`, signed and paid by `owner`. */
  const removeSteps = (owner: OwnerSigner, account: string): RemoveSteps => ({
    removeRule: async (ruleRef) =>
      sent(
        await send(owner, account, "remove_context_rule", [u32(Number(ruleRef))]),
        () => undefined,
      ),
    ruleExists: async (ruleRef) => (await ruleOf(account, ruleRef)) !== null,
    wait,
  });

  /**
   * A compiled mandate made for this network with its current contracts, or a throw naming what
   * differs. One compiled for another network or with an older config would install a rule that
   * `listMandates` and `revokeMandate` do not see as a mandate, while its agent may still pay.
   * The ledger and period values are not compared: they depend on when it was compiled.
   */
  const installable = (compiled: unknown): CompiledMandate => {
    const c = compiled as CompiledMandate;
    if (
      typeof c?.account !== "string" ||
      typeof c.network !== "string" ||
      typeof c.rule?.name !== "string"
    ) {
      throw new TypeError("not a compiled Stellar mandate");
    }
    const stale = (what: string) =>
      new Error(`the compiled mandate ${what}: compile it again with this network's config`);
    if (c.network !== network) throw stale(`is for ${c.network}, not ${network}`);
    const ambitPolicy = field(config.policies.ambitPolicy, "policies.ambitPolicy");
    if (c.rule.policies.length !== 1 || c.rule.policies[0] !== ambitPolicy) {
      throw stale("names another ambit-policy");
    }
    if (c.spendingLimitPolicy !== field(config.policies.spendingLimit, "policies.spendingLimit")) {
      throw stale("names another spending limit");
    }
    const verifier = field(config.verifiers.ed25519, "verifiers.ed25519");
    if (c.rule.signers.some((s) => s.verifier !== verifier)) {
      throw stale("names another ed25519 verifier");
    }
    const { contract } = c.rule.contextType;
    if (!config.assets.some((a) => a.contract === contract)) {
      throw stale(`is for ${contract}, an asset this network does not list`);
    }
    return c;
  };

  /** A rule with ambit-policy on one contract: an Ambit mandate. */
  const isMandateRule = (rule: ContextRule): rule is MandateRule =>
    rule.policies.includes(field(config.policies.ambitPolicy, "policies.ambitPolicy")) &&
    rule.contextType.kind === "CallContract";

  /** The mandate a rule holds, or null if the rule is not an Ambit mandate. */
  const toMandate = async (
    account: string,
    rule: ContextRule,
    latest: Ledger,
  ): Promise<OnChainMandate | null> => {
    const ambitPolicy = field(config.policies.ambitPolicy, "policies.ambitPolicy");
    if (!isMandateRule(rule)) return null;
    const ruleRef = String(rule.id);
    const { contract } = rule.contextType;
    const asset = config.assets.find((a) => a.contract === contract);
    if (!asset) throw new UnsupportedAsset(account, ruleRef, contract);

    const read = { minLedger: latest.sequence };
    const limitPolicy = config.policies.spendingLimit;
    const hasLimit = limitPolicy !== null && rule.policies.includes(limitPolicy);
    const [ambit, limit] = await Promise.all([
      getAmbitConfig(rpc, account, rule.id, { ...read, policy: ambitPolicy }),
      hasLimit
        ? getSpendingLimitData(rpc, account, rule.id, { ...read, policy: limitPolicy })
        : null,
    ]);
    if (!ambit) throw new ChainReadError(`rule ${ruleRef} lists ambit-policy but has no config`);

    return {
      chain: network,
      account,
      ruleRef,
      name: rule.name,
      mandateHash: ambit.mandateHash,
      agents: rule.signers.flatMap((s) =>
        s.kind === "External" && s.publicKey ? [s.publicKey] : [],
      ),
      payees: ambit.payees,
      asset: { symbol: asset.symbol, contract },
      decimals: asset.decimals,
      maxPerPayment: ambit.maxPerPayment,
      period: limit ? toPeriod(limit) : null,
      validUntil:
        rule.validUntil === null
          ? null
          : {
              position: rule.validUntil,
              unit: "ledger",
              approxTime: new Date(
                latest.closeTime.getTime() +
                  (rule.validUntil - latest.sequence) * LEDGER_SECONDS * 1000,
              ).toISOString(),
            },
      installState: limit ? "complete" : "incomplete",
    };
  };

  return {
    chain: network,

    async currentPosition() {
      const latest = await rpc.latestLedger();
      return { position: latest.sequence, time: latest.closeTime };
    },

    // The stock OpenZeppelin account build from the config, with the owner as its one signer.
    async createAccount(owner) {
      const { account, txHash } = await deployAccount({
        network,
        config,
        ...server,
        source: owner,
        ownerPublicKey: owner.address,
      });
      return { account, txHashes: [txHash] };
    },

    compile: (mandate, at): CompileResult =>
      compile(mandate, {
        network,
        now: at.time,
        currentLedger: at.position,
        assets: config.assets,
        ed25519Verifier: field(config.verifiers.ed25519, "verifiers.ed25519"),
        ambitPolicy: field(config.policies.ambitPolicy, "policies.ambitPolicy"),
        spendingLimit: field(config.policies.spendingLimit, "policies.spendingLimit"),
      }),

    async findMandate(account, mandateHash) {
      const ambitPolicy = field(config.policies.ambitPolicy, "policies.ambitPolicy");
      const { rules, latest } = await rulesOf(account);
      const candidates = rules.filter(isMandateRule);
      const matches = (ambit: AmbitConfig | null) => ambit?.mandateHash === mandateHash;
      const configs = await inBatches(
        candidates,
        (rule) =>
          getAmbitConfig(rpc, account, rule.id, {
            minLedger: latest.sequence,
            policy: ambitPolicy,
          }),
        (found) => found.some(matches),
      );
      const rule = candidates[configs.findIndex(matches)];
      return rule ? String(rule.id) : null;
    },

    async readMandate(account, ruleRef) {
      const id = Number(ruleRef);
      if (!Number.isInteger(id) || id < 0) throw new TypeError(`not a rule ID: ${ruleRef}`);
      await accountInstance(account);
      const latest = await rpc.latestLedger();
      const rule = await getContextRule(rpc, account, id, { minLedger: latest.sequence });
      return rule ? toMandate(account, rule, latest) : null;
    },

    async listMandates(account) {
      const { rules, latest } = await rulesOf(account);
      const mandates = await inBatches(rules, (rule) => toMandate(account, rule, latest));
      return mandates.filter((m) => m !== null);
    },

    async installMandate(compiled, owner) {
      const c = installable(compiled);
      const { account } = c;
      await accountInstance(account);
      const { spendingLimit, periodLedgers } = c.spendingLimitParams;
      return install(
        {
          addRule: async () =>
            sent(await send(owner, account, "add_context_rule", addRuleArgs(c)), (r) =>
              String((r as { id: number }).id),
            ),
          // The rule name carries the mandate hash, so it finds this mandate's rule.
          findRule: async () => {
            const found = (await rulesOf(account)).rules.find((r) => r.name === c.rule.name);
            return found ? String(found.id) : null;
          },
          addLimit: async (ruleRef) =>
            sent(
              await send(owner, account, "add_policy", [
                u32(Number(ruleRef)),
                addr(c.spendingLimitPolicy),
                spendingLimitParams(spendingLimit, periodLedgers),
              ]),
              () => undefined,
            ),
          hasLimit: async (ruleRef) =>
            (await ruleOf(account, ruleRef))?.policies.includes(c.spendingLimitPolicy) ?? false,
          ...removeSteps(owner, account),
        },
        retryDelayMs,
      );
    },

    async revokeMandate(account, ruleRef, owner) {
      await removable(account, ruleRef);
      const removed = await removeRule(removeSteps(owner, account), ruleRef, retryDelayMs);
      if (!removed.ok) throw new Error(`remove_context_rule failed: ${removed.error}`);
      return { txHashes: removed.hash ? [removed.hash] : [] };
    },

    // The first error the tables know names the reason. Errors come innermost first.
    refusalReason(account, errors) {
      const { ambitPolicy, spendingLimit } = config.policies;
      const assets = new Set(config.assets.map((a) => a.contract));
      const table = (source: string) =>
        source === account
          ? REFUSALS.account
          : source === ambitPolicy
            ? REFUSALS.ambitPolicy
            : source === spendingLimit
              ? REFUSALS.spendingLimit
              : assets.has(source)
                ? REFUSALS.asset
                : undefined;
      for (const error of errors) {
        const reason = error.host ? HOST_REFUSALS[error.host] : table(error.source)?.[error.code];
        if (reason) return { reason, errors: [error] };
      }
      return { reason: "unknown", errors };
    },
  };
};
