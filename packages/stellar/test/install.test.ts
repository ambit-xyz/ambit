import { MandateInstallError } from "@ambit-xyz/core";
import { describe, expect, it } from "vitest";
import { type InstallSteps, install, SETTLE_MS, type Sent } from "../src/install.js";

const ok = <T>(value: T, hash = "h"): Sent<T> => ({ ok: true, hash, value });
const temporary = (maybeApplied = false, hash?: string): Sent<never> => ({
  ok: false,
  error: "timeout",
  transient: true,
  maybeApplied,
  ...(hash ? { hash } : {}),
});
const refused: Sent<never> = { ok: false, error: "refused", transient: false, maybeApplied: false };

/** An answer, or an error to throw in its place. */
type Answer<T> = T | Error;

/** Steps that answer from queues and record what was sent. */
const fake = (script: {
  addRule?: Answer<Sent<string>>[];
  addLimit?: Answer<Sent<void>>[];
  removeRule?: Answer<Sent<void>>[];
  /** What findRule returns, call by call; the last answer repeats. */
  findRule?: Answer<string | null>[];
  hasLimit?: Answer<boolean>[];
  ruleExists?: boolean[];
}) => {
  const sent: string[] = [];
  const waits: number[] = [];
  const next = <T>(queue: Answer<T>[] | undefined, fallback: T): T => {
    const answer = queue && queue.length > 1 ? queue.shift() : (queue?.[0] ?? fallback);
    if (answer instanceof Error) throw answer;
    return answer as T;
  };
  const send = <T>(name: string, queue: Answer<Sent<T>>[] | undefined, fallback: Sent<T>) => {
    sent.push(name);
    return next(queue, fallback);
  };
  const steps: InstallSteps = {
    addRule: async () => send("addRule", script.addRule, ok("7", "h1")),
    findRule: async () => next(script.findRule, null),
    addLimit: async () => send("addLimit", script.addLimit, ok(undefined, "h2")),
    hasLimit: async () => next(script.hasLimit, false),
    removeRule: async () => send("removeRule", script.removeRule, ok(undefined, "h3")),
    ruleExists: async () => next(script.ruleExists, true),
    wait: async (ms) => {
      waits.push(ms);
    },
  };
  return { steps, sent, waits };
};

const failure = (steps: InstallSteps) =>
  install(steps, 10).then(
    () => null,
    (e: unknown) => e as MandateInstallError,
  );

describe("install", () => {
  it("sends both calls once and returns the rule and both hashes", async () => {
    const { steps, sent, waits } = fake({});
    expect(await install(steps, 10)).toEqual({ ruleRef: "7", txHashes: ["h1", "h2"] });
    expect(sent).toEqual(["addRule", "addLimit"]);
    expect(waits).toEqual([]);
  });

  it("refuses a mandate already on the chain and sends nothing", async () => {
    const { steps, sent } = fake({ findRule: ["3"] });
    const err = await failure(steps);
    expect(err).toBeInstanceOf(MandateInstallError);
    expect(err?.message).toContain("already on the chain as rule 3");
    expect(sent).toEqual([]);
  });

  describe("add_context_rule", () => {
    it("is not sent again after a failure that cannot have landed", async () => {
      for (const answer of [temporary(), refused]) {
        // A lookup after the failure would find a rule, but a call that cannot have landed made
        // none, so no lookup is made.
        const { steps, sent, waits } = fake({ addRule: [answer], findRule: [null, "9"] });
        const err = await failure(steps);
        expect(err).toMatchObject({ ruleRef: null, rolledBack: true });
        expect(err?.message).toBe(`add_context_rule failed: ${answer.ok ? "" : answer.error}`);
        expect(sent).toEqual(["addRule"]);
        expect(waits).toEqual([]);
      }
    });

    it("waits until a call that may have landed no longer can, then finds nothing", async () => {
      const { steps, sent, waits } = fake({ addRule: [temporary(true)], findRule: [null] });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: null, rolledBack: true });
      expect(sent).toEqual(["addRule"]);
      expect(waits).toEqual([SETTLE_MS]);
    });

    it("counts a throw as a call that may have landed", async () => {
      const { steps, waits } = fake({ addRule: [new Error("socket hang up")] });
      const err = await failure(steps);
      expect(err?.message).toBe("add_context_rule failed: socket hang up");
      expect(waits).toEqual([SETTLE_MS]);
    });

    it("removes a rule that landed late instead of completing it", async () => {
      const { steps, sent, waits } = fake({ addRule: [temporary(true)], findRule: [null, "7"] });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: "7", rolledBack: true });
      expect(err?.message).toBe(
        "add_context_rule failed: timeout, but the rule landed later as rule 7. Rule 7 was removed again.",
      );
      expect(sent).toEqual(["addRule", "removeRule"]);
      expect(waits).toEqual([SETTLE_MS]);
    });

    it("does not claim a rollback when it cannot read whether the call landed", async () => {
      const { steps, sent } = fake({
        addRule: [temporary(true)],
        findRule: [null, new Error("rpc down")],
      });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: null, rolledBack: false });
      expect(err?.message).toContain("could not be read to check: rpc down");
      expect(sent).toEqual(["addRule"]);
    });
  });

  describe("add_policy", () => {
    it("is not sent again after a failure: the rule is removed", async () => {
      for (const answer of [temporary(), refused]) {
        const { steps, sent, waits } = fake({ addLimit: [answer] });
        const err = await failure(steps);
        expect(err).toMatchObject({ ruleRef: "7", rolledBack: true });
        expect(err?.message).toContain("Rule 7 was removed again");
        expect(sent).toEqual(["addRule", "addLimit", "removeRule"]);
        expect(waits).toEqual([]);
      }
    });

    it("counts a call that landed late as done", async () => {
      const late = fake({ addLimit: [temporary(true, "h2")], hasLimit: [true] });
      expect(await install(late.steps, 10)).toEqual({ ruleRef: "7", txHashes: ["h1", "h2"] });
      expect(late.sent).toEqual(["addRule", "addLimit"]);
      expect(late.waits).toEqual([SETTLE_MS]);

      // Without a hash, the network may never have answered: only the rule's hash is known.
      const unknown = fake({ addLimit: [new Error("socket hang up")], hasLimit: [true] });
      expect(await install(unknown.steps, 10)).toEqual({ ruleRef: "7", txHashes: ["h1"] });
    });

    it("removes the rule when a call that may have landed did not", async () => {
      const { steps, sent, waits } = fake({ addLimit: [temporary(true)], hasLimit: [false] });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: "7", rolledBack: true });
      expect(sent).toEqual(["addRule", "addLimit", "removeRule"]);
      expect(waits).toEqual([SETTLE_MS]);
    });

    it("removes the rule when the chain cannot say whether the call landed", async () => {
      const { steps, sent } = fake({
        addLimit: [temporary(true)],
        hasLimit: [new Error("rpc down")],
      });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: "7", rolledBack: true });
      expect(err?.message).toContain("could not be read to check: rpc down");
      expect(sent).toEqual(["addRule", "addLimit", "removeRule"]);
    });
  });

  describe("cleaning up", () => {
    it("retries a temporary failure of the removal", async () => {
      const { steps, sent, waits } = fake({
        addLimit: [refused],
        removeRule: [temporary(), ok(undefined, "h3")],
      });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: "7", rolledBack: true });
      expect(sent).toEqual(["addRule", "addLimit", "removeRule", "removeRule"]);
      expect(waits).toEqual([10]);
    });

    it("counts a removal that landed late as done", async () => {
      const { steps, sent } = fake({
        addLimit: [refused],
        removeRule: [temporary(true)],
        ruleExists: [false],
      });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: "7", rolledBack: true });
      expect(sent).toEqual(["addRule", "addLimit", "removeRule"]);
    });

    it("says the rule is left, and that it must be revoked, when the removal fails", async () => {
      const { steps } = fake({ addLimit: [refused], removeRule: [refused] });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: "7", rolledBack: false });
      expect(err?.message).toBe(
        "add_policy failed: refused. Removing rule 7 failed too: refused. The rule is still on " +
          "the chain without its spending limit, which lets its agent pay with no period cap: " +
          "revoke it.",
      );
    });

    it("says what it cannot know", async () => {
      // The removal may have landed, and so may the spending limit.
      const { steps } = fake({
        addLimit: [temporary(true)],
        hasLimit: [new Error("rpc down")],
        removeRule: [temporary(true), refused],
      });
      const err = await failure(steps);
      expect(err).toMatchObject({ ruleRef: "7", rolledBack: false });
      expect(err?.message).toContain(
        "The rule may still be on the chain and may lack its spending limit",
      );
    });
  });
});
