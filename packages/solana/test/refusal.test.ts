import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROGRAM_ERROR_BASE, refusalOf } from "../src/refusal.js";

const custom = (code: number) => ({ InstructionError: [0, { Custom: code }] });

// The program's errors, in declaration order: variant N has code 6000 + N.
const source = readFileSync(
  new URL("../../../contracts/solana/ambit-account/src/common/error.rs", import.meta.url),
  "utf8",
);
const variants = [...source.matchAll(/^ {4}([A-Z][A-Za-z0-9]+),$/gm)].map((m) => m[1] as string);

// Two errors carry the name the other chain packages use for the same refusal.
const RENAMED: Record<string, string> = {
  RuleExpired: "expired",
  WrongContext: "ruleNotApplicable",
};
const reasonFor = (variant: string) =>
  RENAMED[variant] ?? `${variant.charAt(0).toLowerCase()}${variant.slice(1)}`;

describe("refusalOf", () => {
  it("finds the program's errors in its source", () => {
    expect(variants.length).toBeGreaterThanOrEqual(19);
    expect(variants[0]).toBe("RuleNotFound");
  });

  it.each(variants.map((variant, i) => [PROGRAM_ERROR_BASE + i, variant] as const))(
    "names code %i (%s)",
    (code, variant) => {
      const refusal = refusalOf(custom(code));
      expect(refusal.reason).toBe(reasonFor(variant));
      expect(refusal.code).toBe(code);
      expect(refusal.message).not.toContain("does not recognise");
    },
  );

  it("reads a code the RPC client gives as a bigint", () => {
    const refusal = refusalOf({ InstructionError: [0n, { Custom: 6004n }] });
    expect(refusal).toMatchObject({ reason: "payeeNotAllowed", code: 6004 });
    expect(refusal.detail).toBe('{"InstructionError":[0,{"Custom":6004}]}');
  });

  it("names the token program's insufficient funds", () => {
    expect(refusalOf(custom(1)).reason).toBe("insufficientBalance");
  });

  it("names a payee without a token account, from the simulation's log", () => {
    const log =
      "Program log: AnchorError caused by account: destination. Error Code: AccountNotInitialized. Error Number: 3012.";
    expect(refusalOf(custom(3012), [log]).reason).toBe("payeeCannotReceive");
    expect(refusalOf(custom(3012), [log.replace("destination", "smart_account")]).reason).toBe(
      "unknown",
    );
    expect(refusalOf(custom(3012)).reason).toBe("unknown");
  });

  it.each(["AccountNotFound", "InsufficientFundsForFee"])(
    "names a fee payer short of SOL: %s",
    (error) => {
      expect(refusalOf(error)).toMatchObject({ reason: "feeNotCovered", code: null });
    },
  );

  it("keeps what it does not recognise", () => {
    const beyond = refusalOf(custom(PROGRAM_ERROR_BASE + variants.length));
    expect(beyond.reason).toBe("unknown");
    expect(beyond.message).toContain(String(PROGRAM_ERROR_BASE + variants.length));

    const other = refusalOf({ InstructionError: [1, "InvalidAccountData"] });
    expect(other).toMatchObject({ reason: "unknown", code: null });
    expect(other.detail).toBe('{"InstructionError":[1,"InvalidAccountData"]}');
  });
});
