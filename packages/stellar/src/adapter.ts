import {
  type ChainAdapter,
  type ChainId,
  type OnChainMandate,
  parseChainId,
  type RefusalReason,
  required,
  UnsupportedAccount,
  UnsupportedAsset,
} from "@ambit/core";
import { type CompileResult, compile, LEDGER_SECONDS } from "./compile.js";
import { type ContextRule, getContextRule, instanceU32 } from "./low-level/account.js";
import { getAmbitConfig, getSpendingLimitData } from "./low-level/policy.js";
import { ChainReadError, createRpc, type Ledger, type Rpc } from "./low-level/rpc.js";
import type { StellarNetworkConfig } from "./network.js";

export type StellarAdapterOptions = {
  /** A `stellar:` CAIP-2 ID. */
  network: ChainId;
  /** The network's entry, from `stellarConfig`. */
  config: StellarNetworkConfig;
  /** Overrides `config.rpcUrl`, for example a private RPC provider. */
  rpcUrl?: string;
};

/** Reasons by the contract that raised the code. Any contract but the two policies is the account. */
const REFUSALS: Record<
  "account" | "ambitPolicy" | "spendingLimit",
  Record<number, RefusalReason>
> = {
  account: {
    3000: "ruleNotFound",
    // UnvalidatedContext: expired, a call to another contract, or a signer not on the rule. The
    // chain cannot tell them apart.
    3002: "ruleNotApplicable",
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
  },
};

/** The Stellar `ChainAdapter`. Reads only: it never signs or submits. */
export const stellar = (opts: StellarAdapterOptions): ChainAdapter => {
  const rpc = createRpc(opts.config, opts.network, opts.rpcUrl ? { rpcUrl: opts.rpcUrl } : {});
  return stellarAdapter(opts.network, opts.config, rpc);
};

/** `stellar` over a given RPC. Not exported from the package: tests pass a fake server. */
export const stellarAdapter = (
  network: ChainId,
  config: StellarNetworkConfig,
  rpc: Rpc,
): ChainAdapter => {
  if (parseChainId(network).namespace !== "stellar") {
    throw new Error(`not a Stellar network: ${network}`);
  }
  const field = <T>(value: T | null, name: string) => required(value, name, network);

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

  /** The mandate a rule holds, or null if the rule is not an Ambit mandate. */
  const toMandate = async (
    account: string,
    rule: ContextRule,
    latest: Ledger,
  ): Promise<OnChainMandate | null> => {
    const ambitPolicy = field(config.policies.ambitPolicy, "policies.ambitPolicy");
    if (!rule.policies.includes(ambitPolicy) || rule.contextType.kind !== "CallContract") {
      return null;
    }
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

    // The spending limit drops expired entries only when a payment runs, so its cached total can
    // still count them. The window is computed from the history instead.
    const cutoff = limit ? Math.max(0, latest.sequence - limit.periodLedgers) : 0;
    const spent = (limit?.history ?? [])
      .filter((entry) => entry.ledger > cutoff)
      .reduce((sum, entry) => sum + entry.amount, 0n);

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
      period: limit
        ? { limit: limit.spendingLimit, spent, length: limit.periodLedgers, lengthUnit: "ledger" }
        : null,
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

    async readMandate(account, ruleRef) {
      const id = Number(ruleRef);
      if (!Number.isInteger(id) || id < 0) throw new TypeError(`not a rule ID: ${ruleRef}`);
      await accountInstance(account);
      const latest = await rpc.latestLedger();
      const rule = await getContextRule(rpc, account, id, { minLedger: latest.sequence });
      return rule ? toMandate(account, rule, latest) : null;
    },

    async listMandates(account) {
      // Rule IDs only grow and a removed one leaves a gap, and the account has no call that lists
      // rules. Its instance storage keeps the next ID and the number of active rules, so every ID
      // below the first is tried until the second is reached.
      const instance = await accountInstance(account);
      const nextId = instanceU32(instance.storage, "NextId");
      const count = instanceU32(instance.storage, "Count");
      const latest = await rpc.latestLedger();
      const read = { minLedger: Math.max(latest.sequence, instance.ledger) };
      const mandates: OnChainMandate[] = [];
      let seen = 0;
      for (let id = 0; id < nextId && seen < count; id++) {
        const rule = await getContextRule(rpc, account, id, read);
        if (!rule) continue;
        seen++;
        const mandate = await toMandate(account, rule, latest);
        if (mandate) mandates.push(mandate);
      }
      if (seen !== count) {
        throw new ChainReadError(`found ${seen} rules, the account reports ${count}: it changed`);
      }
      return mandates;
    },

    // The first error the table knows names the reason. Errors come innermost first.
    refusalReason(errors) {
      const { ambitPolicy, spendingLimit } = config.policies;
      for (const { source, code } of errors) {
        const from =
          source === ambitPolicy
            ? "ambitPolicy"
            : source === spendingLimit
              ? "spendingLimit"
              : "account";
        const reason = REFUSALS[from][code];
        if (reason) return reason;
      }
      return "unknown";
    },
  };
};
