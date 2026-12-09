// Installing a mandate on Stellar takes two owner transactions (add the rule with ambit-policy,
// then add the spending limit), and the rule must never stay without the spending limit. This
// module holds that sequence with its retries and rollback, over steps the adapter provides, so it
// can be tested without a chain.
import { MandateInstallError } from "@ambit/core";
import { TX_TIMEOUT_SECONDS } from "./low-level/auth.js";

/** The result of sending one transaction. */
export type Sent<T> =
  | { ok: true; hash: string; value: T }
  | { ok: false; error: string; transient: boolean; maybeApplied: boolean };

export type InstallSteps = {
  /** Sends `add_context_rule`; the value is the new rule's ID. */
  addRule(): Promise<Sent<string>>;
  /** The ID of the rule `addRule` creates, if it is already on the chain. */
  findRule(): Promise<string | null>;
  addLimit(ruleRef: string): Promise<Sent<void>>;
  hasLimit(ruleRef: string): Promise<boolean>;
  removeRule(ruleRef: string): Promise<Sent<void>>;
  ruleExists(ruleRef: string): Promise<boolean>;
  wait(ms: number): Promise<void>;
};

/** How many times a temporary failure is retried after the first attempt. */
export const MAX_RETRIES = 3;

/** Long enough for every transaction sent so far to have landed or expired. */
export const SETTLE_MS = (TX_TIMEOUT_SECONDS + 10) * 1000;

type Outcome<T> =
  | { ok: true; value: T; hash: string | null }
  | { ok: false; error: string; maybeApplied: boolean };

/**
 * Sends until it succeeds. Only a temporary failure is retried; a refusal is final. Before each
 * retry `already` reads the chain, and a value from it means the effect is there: that counts as
 * success without sending again. If the chain cannot be read, nothing is sent on that attempt.
 *
 * `maybeApplied` in a failure is true if any attempt may have landed, not only the last: a later
 * attempt can be refused because an earlier one landed after the chain was read.
 */
export const retrying = async <T>(
  send: () => Promise<Sent<T>>,
  already: () => Promise<T | null>,
  wait: (ms: number) => Promise<void>,
  delayMs: number,
): Promise<Outcome<T>> => {
  let error = "not sent";
  let maybeApplied = false;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      await wait(delayMs * attempt);
      try {
        const found = await already();
        if (found !== null) return { ok: true, value: found, hash: null };
      } catch (e) {
        error = `could not read the chain before retrying: ${(e as Error).message}`;
        continue;
      }
    }
    let sent: Sent<T>;
    try {
      sent = await send();
    } catch (e) {
      sent = { ok: false, error: (e as Error).message, transient: true, maybeApplied: true };
    }
    if (sent.ok) return { ok: true, value: sent.value, hash: sent.hash };
    error = sent.error;
    maybeApplied ||= sent.maybeApplied;
    if (!sent.transient) break;
  }
  return { ok: false, error, maybeApplied };
};

export const installWithRetry = async (
  steps: InstallSteps,
  delayMs: number,
): Promise<{ ruleRef: string; txHashes: string[] }> => {
  // A rule of the same name holds this very mandate already. Going on would mistake it for ours,
  // and a failed second call would then remove a working mandate.
  const existing = await steps.findRule();
  if (existing !== null) {
    throw new MandateInstallError(
      `this mandate is already on the chain as rule ${existing}`,
      null,
      true,
    );
  }

  const hashes: string[] = [];
  const rule = await retrying(steps.addRule, steps.findRule, steps.wait, delayMs);
  let ruleRef: string;
  if (rule.ok) {
    ruleRef = rule.value;
    if (rule.hash) hashes.push(rule.hash);
  } else {
    if (!rule.maybeApplied) {
      throw new MandateInstallError(`add_context_rule failed: ${rule.error}`, null, true);
    }
    // An attempt may have landed. Once none can land any more, the chain says whether one did:
    // if so, carry on with that rule, so it gets its spending limit or is removed.
    await steps.wait(SETTLE_MS);
    let late: string | null;
    try {
      late = await steps.findRule();
    } catch (e) {
      throw new MandateInstallError(
        `add_context_rule failed: ${rule.error}. It may have landed, and the chain could not be ` +
          `read to check: ${(e as Error).message}. List the account's mandates before trying ` +
          "again, and revoke this one if it is there without its spending limit.",
        null,
        false,
      );
    }
    if (late === null) {
      throw new MandateInstallError(`add_context_rule failed: ${rule.error}`, null, true);
    }
    ruleRef = late;
  }

  const limit = await retrying(
    () => steps.addLimit(ruleRef),
    async () => ((await steps.hasLimit(ruleRef)) ? undefined : null),
    steps.wait,
    delayMs,
  );
  if (limit.ok) {
    if (limit.hash) hashes.push(limit.hash);
    return { ruleRef, txHashes: hashes };
  }

  // The rule must not stay without its spending limit: remove it.
  const removed = await retrying(
    () => steps.removeRule(ruleRef),
    async () => ((await steps.ruleExists(ruleRef)) ? null : undefined),
    steps.wait,
    delayMs,
  );
  if (removed.ok) {
    throw new MandateInstallError(
      `add_policy failed: ${limit.error}. Rule ${ruleRef} was removed again.`,
      ruleRef,
      true,
    );
  }
  throw new MandateInstallError(
    `add_policy failed: ${limit.error}. Removing rule ${ruleRef} failed too: ${removed.error}. ` +
      "The rule is on the chain without its spending limit: revoke it.",
    ruleRef,
    false,
  );
};
