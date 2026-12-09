import { MandateInstallError } from "@ambit/core";
import { describe, expect, it } from "vitest";
import {
  type InstallSteps,
  installWithRetry,
  MAX_RETRIES,
  SETTLE_MS,
  type Sent,
} from "../src/install.js";

const ok = <T>(value: T, hash = "h"): Sent<T> => ({ ok: true, hash, value });
const temporary = (maybeApplied = false): Sent<never> => ({
  ok: false,
  error: "timeout",
  transient: true,
  maybeApplied,
});
const refused: Sent<never> = { ok: false, error: "refused", transient: false, maybeApplied: false };

/** Steps that answer from queues and record what was sent. */
const fake = (script: {
  addRule?: Sent<string>[];
  addLimit?: Sent<void>[];
  removeRule?: Sent<void>[];
  /** What findRule returns, call by call; the last answer repeats. */
  findRule?: (string | null | Error)[];
  hasLimit?: boolean[];
  ruleExists?: boolean[];
}) => {
  const sent: string[] = [];
  const waits: number[] = [];
  const next = <T>(queue: T[] | undefined, fallback: T): T =>
    queue && queue.length > 1 ? (queue.shift() as T) : (queue?.[0] ?? fallback);
  const send = <T>(name: string, answer: Sent<T>) => {
    sent.push(name);
    return answer;
  };
  const steps: InstallSteps = {
    addRule: async () => send("addRule", next(script.addRule, ok("7", "h1"))),
    findRule: async () => {
      const answer = next(script.findRule, null);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    addLimit: async () => send("addLimit", next(script.addLimit, ok(undefined, "h2"))),
    hasLimit: async () => next(script.hasLimit, false),
    removeRule: async () => send("removeRule", next(script.removeRule, ok(undefined, "h3"))),
    ruleExists: async () => next(script.ruleExists, true),
    wait: async (ms) => {
      waits.push(ms);
    },
  };
  return { steps, sent, waits };
};

const failure = (steps: InstallSteps) =>
  installWithRetry(steps, 10).then(
    () => null,
    (e: unknown) => e as MandateInstallError,
  );

describe("installWithRetry", () => {
  it("sends both calls and returns the rule and both hashes", async () => {
    const { steps, sent } = fake({});
    expect(await installWithRetry(steps, 10)).toEqual({ ruleRef: "7", txHashes: ["h1", "h2"] });
    expect(sent).toEqual(["addRule", "addLimit"]);
  });

  it("refuses a mandate already on the chain and sends nothing", async () => {
    const { steps, sent } = fake({ findRule: ["3"] });
    const err = await failure(steps);
    expect(err).toBeInstanceOf(MandateInstallError);
    expect(err?.message).toContain("already on the chain as rule 3");
    expect(sent).toEqual([]);
  });

  it("retries a temporary failure, waiting longer each time", async () => {
    const { steps, sent, waits } = fake({ addRule: [temporary(), temporary(), ok("7", "h1")] });
    expect((await installWithRetry(steps, 10)).ruleRef).toBe("7");
    expect(sent).toEqual(["addRule", "addRule", "addRule", "addLimit"]);
    expect(waits).toEqual([10, 20]);
  });

  it(`gives up after ${MAX_RETRIES} retries`, async () => {
    const { steps, sent } = fake({ addRule: [temporary()] });
    const err = await failure(steps);
    expect(err?.ruleRef).toBeNull();
    expect(sent.filter((s) => s === "addRule")).toHaveLength(MAX_RETRIES + 1);
  });

  it("does not retry a refusal, and does not look for a rule it never created", async () => {
    // Before the first send no rule exists; after the refusal a lookup would find one, but a
    // refusal never landed, so none is made.
    const { steps, sent } = fake({ addRule: [refused], findRule: [null, "9"] });
    const err = await failure(steps);
    expect(err?.message).toContain("add_context_rule failed: refused");
    expect(err?.ruleRef).toBeNull();
    expect(sent).toEqual(["addRule"]);
  });

  it("finds the rule a timed-out call created instead of creating a second one", async () => {
    // Timed out, then the lookup before the retry finds the rule: no second add_context_rule.
    const { steps, sent } = fake({ addRule: [temporary(true)], findRule: [null, "7"] });
    expect(await installWithRetry(steps, 10)).toEqual({ ruleRef: "7", txHashes: ["h2"] });
    expect(sent).toEqual(["addRule", "addLimit"]);
  });

  it("goes on with a rule that landed late, though the last attempt was refused", async () => {
    // Attempt 1 times out but lands after the lookup before attempt 2, which is then refused.
    // The refusal is caused by the first rule, so the chain is read once nothing can land any more.
    const { steps, sent, waits } = fake({
      addRule: [temporary(true), refused],
      findRule: [null, null, "7"],
    });
    expect(await installWithRetry(steps, 10)).toEqual({ ruleRef: "7", txHashes: ["h2"] });
    expect(sent).toEqual(["addRule", "addRule", "addLimit"]);
    expect(waits).toEqual([10, SETTLE_MS]);
  });

  it("reports nothing installed when no attempt landed in the end", async () => {
    const { steps, waits } = fake({ addRule: [temporary(true), refused], findRule: [null] });
    const err = await failure(steps);
    expect(err).toMatchObject({ ruleRef: null, rolledBack: true });
    expect(waits).toEqual([10, SETTLE_MS]);
  });

  it("does not claim a rollback when it cannot read whether an attempt landed", async () => {
    const { steps, sent } = fake({
      addRule: [temporary(true), refused],
      findRule: [null, null, new Error("rpc down")],
    });
    const err = await failure(steps);
    expect(err).toMatchObject({ ruleRef: null, rolledBack: false });
    expect(err?.message).toContain("could not be read to check: rpc down");
    expect(sent).toEqual(["addRule", "addRule"]);
  });

  it("does not send again while the chain cannot be read", async () => {
    const { steps, sent } = fake({
      addRule: [temporary(), ok("7", "h1")],
      findRule: [null, new Error("rpc down"), null],
    });
    expect((await installWithRetry(steps, 10)).ruleRef).toBe("7");
    // Attempt 1 sends, attempt 2 cannot read and skips, attempt 3 reads and sends.
    expect(sent).toEqual(["addRule", "addRule", "addLimit"]);
  });

  it("counts a spending limit already on the rule as done", async () => {
    const { steps, sent } = fake({ addLimit: [temporary(true)], hasLimit: [true] });
    expect(await installWithRetry(steps, 10)).toEqual({ ruleRef: "7", txHashes: ["h1"] });
    expect(sent).toEqual(["addRule", "addLimit"]);
  });

  it("removes the rule when the spending limit cannot be added", async () => {
    const { steps, sent } = fake({ addLimit: [refused] });
    const err = await failure(steps);
    expect(err).toMatchObject({ ruleRef: "7", rolledBack: true });
    expect(err?.message).toContain("Rule 7 was removed again");
    expect(sent).toEqual(["addRule", "addLimit", "removeRule"]);
  });

  it("says so when removing the rule fails too", async () => {
    const { steps } = fake({ addLimit: [refused], removeRule: [refused] });
    const err = await failure(steps);
    expect(err).toMatchObject({ ruleRef: "7", rolledBack: false });
    expect(err?.message).toContain("without its spending limit: revoke it");
  });
});
