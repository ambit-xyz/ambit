import { describe, expect, it } from "vitest";
import { explainRefusal } from "./refusal.js";

describe("explainRefusal", () => {
  it("gives the sentence for a known reason", () => {
    expect(
      explainRefusal({ reason: "insufficientBalance", errors: [{ source: "C-USDC", code: 10 }] }),
    ).toBe("The account does not hold enough of the asset for this payment.");
  });

  it("lists the raw errors when the reason is unknown", () => {
    expect(
      explainRefusal({
        reason: "unknown",
        errors: [
          { source: "C-LIMIT", code: 3227 },
          { source: "", code: 6, host: "auth" },
        ],
      }),
    ).toBe(
      "The chain refused the payment for a reason Ambit does not recognise: error 3227 from C-LIMIT, auth error 6.",
    );
    expect(explainRefusal({ reason: "unknown", errors: [] })).toBe(
      "The chain refused the payment without an error code.",
    );
  });
});
