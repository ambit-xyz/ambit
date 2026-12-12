// The owner's flows, for every app that manages mandates: the CLI today, the dashboard later.
//
// Each flow reads the chain through the adapter the app gives it, so this package still knows no
// chain. A flow that writes comes in two steps: `prepare…` reads and checks, signs nothing and
// returns a plan for the app to show; the second step carries the plan out with the owner's
// signer, once the owner has agreed. Reading files and keys, asking and printing stay in the app.
import { type Mandate, type MandateError, mandateHash, toBaseUnits } from "@ambit-xyz/mandate";
import type { ChainAdapter, ChainPosition, InstallResult } from "./adapter.js";
import {
  type CheckResult,
  explainCheck,
  findDuplicateAgent,
  isExpiredAt,
  type PaymentRequest,
  preCheck,
} from "./check.js";
import { UnsupportedAsset } from "./errors.js";
import type { OwnerSigner } from "./signer.js";
import type { OnChainMandate } from "./types.js";

/** A payment or install made now runs in the next position: the last closed one is over. */
export const nextPosition = (at: ChainPosition): number => at.position + 1;

/** What `prune` removes: a mandate that has ended at `position`, or that is missing its period cap. */
export const isPrunable = (m: OnChainMandate, position: number): boolean =>
  isExpiredAt(m, position) || m.installState === "incomplete";

/** A mandate named by its rule, or by its hash when the rule is not known. */
export type MandateQuery = { account: string; ruleRef?: string; mandateHash?: string };

export type FoundMandate = {
  at: ChainPosition;
  account: string;
  /** The rule, or null if no rule holds the mandate. */
  ruleRef: string | null;
  /** The mandate, or null if there is none or it cannot be read (`unreadable`). */
  mandate: OnChainMandate | null;
  /** The mandate has ended at the next position: its agent can no longer pay with it. */
  expired: boolean;
  /** Set when the rule is on an asset the network config does not list, so it cannot be read. */
  unreadable: UnsupportedAsset | null;
};

/**
 * The mandate a query names, as the chain holds it now. A rule on an asset the config does not
 * list throws `UnsupportedAsset`, unless `unreadable` is set: it then counts as found, without its
 * details. Finding by hash needs no asset, so such a rule can still be named by its file.
 */
export const findOnChain = async (
  adapter: ChainAdapter,
  query: MandateQuery,
  opts: { unreadable?: boolean } = {},
): Promise<FoundMandate> => {
  const at = await adapter.currentPosition();
  const none = { at, account: query.account, mandate: null, expired: false, unreadable: null };
  const ruleRef =
    query.ruleRef ??
    (query.mandateHash === undefined
      ? null
      : await adapter.findMandate(query.account, query.mandateHash));
  if (ruleRef === null) return { ...none, ruleRef: null };
  try {
    const mandate = await adapter.readMandate(query.account, ruleRef);
    return {
      ...none,
      // A rule found by hash that is gone by now is no rule; one named directly is kept, so the
      // app can say that rule does not hold a mandate.
      ruleRef: mandate || query.ruleRef !== undefined ? ruleRef : null,
      mandate,
      expired: mandate !== null && isExpiredAt(mandate, nextPosition(at)),
    };
  } catch (e) {
    if (!(e instanceof UnsupportedAsset) || !opts.unreadable) throw e;
    return { ...none, ruleRef, unreadable: e };
  }
};

/** Every mandate on the account, or only those that have ended, and which of them `prune` removes. */
export const accountMandates = async (
  adapter: ChainAdapter,
  account: string,
  opts: { expiredOnly?: boolean } = {},
): Promise<{ at: ChainPosition; mandates: OnChainMandate[]; prunable: OnChainMandate[] }> => {
  const at = await adapter.currentPosition();
  const next = nextPosition(at);
  const all = await adapter.listMandates(account);
  const mandates = opts.expiredOnly ? all.filter((m) => isExpiredAt(m, next)) : all;
  return { at, mandates, prunable: mandates.filter((m) => isPrunable(m, next)) };
};

/** The payment an agent would make, as the owner or agent types it. */
export type PaymentQuery = { to: string; amount: string; asset?: string };

export type PaymentCheck =
  | {
      ok: true;
      found: FoundMandate;
      payment: PaymentRequest;
      result: CheckResult;
      /** One sentence for a person. */
      explanation: string;
    }
  | { ok: false; reason: "badAmount"; found: FoundMandate };

/**
 * Would this payment pass the mandate, at the next position? Answers as the chain would, with
 * what is left. Signs and sends nothing. No mandate found is an answer too: `ruleNotFound`.
 */
export const checkOnChain = async (
  adapter: ChainAdapter,
  query: MandateQuery,
  pay: PaymentQuery,
): Promise<PaymentCheck> => {
  const found = await findOnChain(adapter, query);
  const { mandate } = found;
  let amount = 0n;
  if (mandate) {
    try {
      amount = toBaseUnits(pay.amount, mandate.decimals);
    } catch {
      return { ok: false, reason: "badAmount", found };
    }
  }
  const payment: PaymentRequest = {
    network: adapter.chain,
    asset: pay.asset ?? mandate?.asset.contract ?? "",
    to: pay.to,
    amount,
  };
  const result = preCheck({
    mandate,
    payment,
    position: nextPosition(found.at),
    ...(query.mandateHash === undefined ? {} : { localHash: query.mandateHash }),
  });
  return { ok: true, found, payment, result, explanation: explainCheck(result, mandate, payment) };
};

/** A mandate checked and compiled, ready to install. Nothing is signed yet. */
export type CreatePlan = {
  adapter: ChainAdapter;
  /** The position the checks ran at; the preview and the install use it too. */
  at: ChainPosition;
  mandate: Mandate;
  mandateHash: string;
  compiled: unknown;
  /**
   * The mandate's start date is still ahead. The chain does not check a start date: the agent can
   * pay as soon as the mandate is installed.
   */
  startsLater: boolean;
};

export type CreateCheck =
  | { ok: true; plan: CreatePlan }
  | { ok: false; reason: "invalid"; errors: MandateError[] }
  | { ok: false; reason: "alreadyInstalled"; ruleRef: string }
  | { ok: false; reason: "duplicateAgent"; clash: OnChainMandate };

/**
 * Checks a mandate before the owner is asked: it compiles for the network, it is not on the chain
 * yet, and no other active mandate is for the same agent and asset. One read of the account's
 * mandates answers both chain checks. Throws `UnsupportedAsset` if a mandate on the account is on
 * an asset the config does not list.
 */
export const prepareCreate = async (
  adapter: ChainAdapter,
  input: unknown,
): Promise<CreateCheck> => {
  const at = await adapter.currentPosition();
  const compiled = adapter.compile(input, at);
  if (!compiled.ok) return { ok: false, reason: "invalid", errors: compiled.errors };
  const mandate = input as Mandate;
  const hash = mandateHash(mandate);

  const onChain = await adapter.listMandates(mandate.account);
  const same = onChain.find((m) => m.mandateHash === hash);
  if (same) return { ok: false, reason: "alreadyInstalled", ruleRef: same.ruleRef };
  const clash = findDuplicateAgent(
    onChain,
    mandate.agent.signer.publicKey,
    mandate.asset.contract,
    nextPosition(at),
  );
  if (clash) return { ok: false, reason: "duplicateAgent", clash };

  return {
    ok: true,
    plan: {
      adapter,
      at,
      mandate,
      mandateHash: hash,
      compiled: compiled.compiled,
      startsLater:
        mandate.validFrom !== undefined && Date.parse(mandate.validFrom) > at.time.getTime(),
    },
  };
};

/**
 * Installs a prepared mandate, signed and paid by `owner`. On failure the adapter throws
 * `MandateInstallError`, which says whether anything is left on the chain.
 */
export const installPlan = (plan: CreatePlan, owner: OwnerSigner): Promise<InstallResult> =>
  plan.adapter.installMandate(plan.compiled, owner);

/**
 * Creates an account for `owner`, who is its only signer for managing mandates and pays the fee.
 * One step: nothing on the chain needs checking first, and the app asks the owner before it calls.
 */
export const createAccount = (
  adapter: ChainAdapter,
  owner: OwnerSigner,
): Promise<{ account: string; txHashes: string[] }> => adapter.createAccount(owner);

/** A mandate rule to remove. Nothing is signed yet. */
export type RevokePlan = {
  adapter: ChainAdapter;
  found: FoundMandate & { ruleRef: string };
};

export type RevokeCheck =
  | { ok: true; plan: RevokePlan }
  | { ok: false; reason: "notFound"; found: FoundMandate }
  | { ok: false; reason: "otherMandate"; ruleRef: string; onChainHash: string };

/**
 * Finds the rule to remove. Revoke is the emergency stop, so a rule whose asset the config does
 * not list is still found. A rule named directly that holds another mandate than the query's
 * hash is refused, so the wrong mandate is never removed. The adapter checks on its own that the
 * rule is a mandate.
 */
export const prepareRevoke = async (
  adapter: ChainAdapter,
  query: MandateQuery,
): Promise<RevokeCheck> => {
  const found = await findOnChain(adapter, query, { unreadable: true });
  const { ruleRef, mandate } = found;
  if (ruleRef === null || (!mandate && !found.unreadable)) {
    return { ok: false, reason: "notFound", found };
  }
  if (mandate && query.mandateHash !== undefined && mandate.mandateHash !== query.mandateHash) {
    return { ok: false, reason: "otherMandate", ruleRef, onChainHash: mandate.mandateHash };
  }
  return { ok: true, plan: { adapter, found: { ...found, ruleRef } } };
};

/** Removes the planned rule, signed and paid by `owner`. */
export const revokePlan = (plan: RevokePlan, owner: OwnerSigner): Promise<{ txHashes: string[] }> =>
  plan.adapter.revokeMandate(plan.found.account, plan.found.ruleRef, owner);

/** The mandates `prune` would remove from an account. Nothing is signed yet. */
export type PrunePlan = {
  adapter: ChainAdapter;
  account: string;
  at: ChainPosition;
  /** Expired at the next position, or missing their period cap. Empty: nothing to do. */
  mandates: OnChainMandate[];
};

export const preparePrune = async (adapter: ChainAdapter, account: string): Promise<PrunePlan> => {
  const { at, prunable } = await accountMandates(adapter, account);
  return { adapter, account, at, mandates: prunable };
};

export type PruneOutcome =
  | { ruleRef: string; ok: true; txHashes: string[] }
  | { ruleRef: string; ok: false; error: Error };

/**
 * Removes each planned mandate, one transaction each, signed and paid by `owner`. A removal that
 * fails does not stop the others. `onEach` hears each outcome as it happens.
 */
export const prunePlan = async (
  plan: PrunePlan,
  owner: OwnerSigner,
  onEach: (outcome: PruneOutcome) => void = () => {},
): Promise<PruneOutcome[]> => {
  const outcomes: PruneOutcome[] = [];
  for (const m of plan.mandates) {
    let outcome: PruneOutcome;
    try {
      const { txHashes } = await plan.adapter.revokeMandate(plan.account, m.ruleRef, owner);
      outcome = { ruleRef: m.ruleRef, ok: true, txHashes };
    } catch (e) {
      outcome = { ruleRef: m.ruleRef, ok: false, error: e as Error };
    }
    outcomes.push(outcome);
    onEach(outcome);
  }
  return outcomes;
};
