import { describe, expect, it } from "vitest";
import { spendsInWindow } from "../src/mandate.js";

describe("spendsInWindow", () => {
  const policy = {
    limit: 100n,
    periodSeconds: 3_600,
    history: [
      { at: 1_000n, amount: 10n },
      { at: 2_000n, amount: 20n },
    ],
  };
  const amounts = (now: number) => spendsInWindow(policy, now).map((spend) => spend.amount);

  it("counts a spend until one full period has passed, as the program does", () => {
    expect(amounts(2_000)).toEqual([10n, 20n]);
    expect(amounts(1_000 + 3_599)).toEqual([10n, 20n]);
    expect(amounts(1_000 + 3_600)).toEqual([20n]);
    expect(amounts(2_000 + 3_600)).toEqual([]);
  });
});
