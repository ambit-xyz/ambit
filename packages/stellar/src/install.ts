// Installing a mandate on Stellar takes two owner transactions (add the rule with ambit-policy,
// then add the spending limit), and the rule must never stay without the spending limit. This
// module holds that sequence and its cleanup, over steps the adapter provides, so it can be tested
// without a chain.
//
// Each install call is sent once. A call that fails is not sent again: if it may still have landed,
// the chain is read once it no longer can, and a rule left without its spending limit is removed.
import { MandateInstallError } from "@ambit-xyz/core";
import { TX_TIMEOUT_SECONDS } from "./low-level/auth.js";

/** The result of sending one transaction. `hash` on a failure: the network took it. */
export type Sent<T> =
  | { ok: true; hash: string; value: T }
  | { ok: false; error: string; transient: boolean; maybeApplied: boolean; hash?: string };

/** Sends `remove_context_rule` for a rule, and reads whether the rule is still there. */
export type RemoveSteps = {
  removeRule(ruleRef: string): Promise<Sent<void>>;
  ruleExists(ruleRef: string): Promise<boolean>;
  wait(ms: number): Promise<void>;
};

export type InstallSteps = RemoveSteps & {
  /** Sends `add_context_rule`; the value is the new rule's ID. */
  addRule(): Promise<Sent<string>>;
  /** The ID of the rule `addRule` creates, if it is already on the chain. */
  findRule(): Promise<string | null>;
  addLimit(ruleRef: string): Promise<Sent<void>>;
  hasLimit(ruleRef: string): Promise<boolean>;
};

/** How many times a temporary failure of a removal is retried after the first attempt. */
export const MAX_RETRIES = 3;

/** Long enough for every transaction sent so far to have landed or expired. */
export const SETTLE_MS = (TX_TIMEOUT_SECONDS + 10) * 1000;

type Outcome<T> =
  | { ok: true; value: T; hash: string | null }
  | { ok: false; error: string; maybeApplied: boolean };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Sends once. A throw is a failure that may have landed: the call may have reached the network. */
const once = async <T>(send: () => Promise<Sent<T>>): Promise<Sent<T>> => {
  try {
    return await send();
  } catch (e) {
    return { ok: false, error: message(e), transient: true, maybeApplied: true };
  }
};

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
        error = `could not read the chain before retrying: ${message(e)}`;
        continue;
      }
    }
    const sent = await once(send);
    if (sent.ok) return { ok: true, value: sent.value, hash: sent.hash };
    error = sent.error;
    maybeApplied ||= sent.maybeApplied;
    if (!sent.transient) break;
  }
  return { ok: false, error, maybeApplied };
};

/**
 * Removes a rule. Removing is how a mandate is stopped and how a failed install is cleaned up, so
 * a temporary failure is retried, reading first whether the rule is already gone.
 */
export const removeRule = (steps: RemoveSteps, ruleRef: string, delayMs: number) =>
  retrying(
    () => steps.removeRule(ruleRef),
    async () => ((await steps.ruleExists(ruleRef)) ? null : undefined),
    steps.wait,
    delayMs,
  );

/**
 * Installs a mandate: `add_context_rule`, then `add_policy` for the spending limit, each sent once.
 * Returns the rule and both hashes, or throws `MandateInstallError`. A rule the install created is
 * never left without its spending limit if it can be removed: when the removal fails too, the error
 * names the rule and says it is still there.
 *
 * `delayMs` is the base delay between attempts to remove a rule.
 */
export const install = async (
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

  /**
   * Removes the rule this install created, then throws: the install failed. `limitMissing` false:
   * the chain could not be read to tell whether the rule has its spending limit.
   */
  const cleanUp = async (ruleRef: string, failure: string, limitMissing = true): Promise<never> => {
    const removed = await removeRule(steps, ruleRef, delayMs);
    if (removed.ok) {
      throw new MandateInstallError(
        `${failure}. Rule ${ruleRef} was removed again.`,
        ruleRef,
        true,
      );
    }
    const where = removed.maybeApplied ? "may still be on the chain" : "is still on the chain";
    const what = limitMissing
      ? "without its spending limit, which lets its agent pay with no period cap"
      : "and may lack its spending limit, which would let its agent pay with no period cap";
    throw new MandateInstallError(
      `${failure}. Removing rule ${ruleRef} failed too: ${removed.error}. The rule ${where} ` +
        `${what}: revoke it.`,
      ruleRef,
      false,
    );
  };

  const rule = await once(steps.addRule);
  if (!rule.ok) {
    const failure = `add_context_rule failed: ${rule.error}`;
    if (!rule.maybeApplied) throw new MandateInstallError(failure, null, true);
    // It may have landed. Once it no longer can, the chain says whether it did. A rule that did is
    // the mandate without its spending limit: the install failed, so it is removed.
    await steps.wait(SETTLE_MS);
    let late: string | null;
    try {
      late = await steps.findRule();
    } catch (e) {
      throw new MandateInstallError(
        `${failure}. It may have landed, and the chain could not be read to check: ` +
          `${message(e)}. List the account's mandates, and revoke this one if it is there.`,
        null,
        false,
      );
    }
    if (late === null) throw new MandateInstallError(failure, null, true);
    return cleanUp(late, `${failure}, but the rule landed later as rule ${late}`);
  }

  const ruleRef = rule.value;
  const limit = await once(() => steps.addLimit(ruleRef));
  if (limit.ok) return { ruleRef, txHashes: [rule.hash, limit.hash] };

  const failure = `add_policy failed: ${limit.error}`;
  if (!limit.maybeApplied) return cleanUp(ruleRef, failure);
  // It may have landed: once it no longer can, the chain says whether the mandate is complete. If
  // the chain cannot be read, the rule is removed all the same: it may lack its spending limit.
  await steps.wait(SETTLE_MS);
  let landed: boolean;
  try {
    landed = await steps.hasLimit(ruleRef);
  } catch (e) {
    return cleanUp(
      ruleRef,
      `${failure}. It may have landed, and the chain could not be read to check: ${message(e)}`,
      false,
    );
  }
  if (!landed) return cleanUp(ruleRef, failure);
  return { ruleRef, txHashes: limit.hash ? [rule.hash, limit.hash] : [rule.hash] };
};
