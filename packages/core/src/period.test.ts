import { describe, expect, it } from "vitest";
import { periodWindow } from "./period.js";

// The edges of the window are pinned against the real contracts by the parity table
// (tests/fixtures/checks.json). These cover the arithmetic on its own.

const period = {
  length: 720,
  history: [
    { amount: 5n, position: 1_000 },
    { amount: 10n, position: 1_001 },
    { amount: 10n, position: 1_002 },
  ],
};

describe("periodWindow", () => {
  it("counts every entry while none has left", () => {
    expect(periodWindow(period, 1_719)).toEqual({ spent: 25n, payments: 3, resetsAt: 1_720 });
  });

  it("drops an entry at exactly position - length", () => {
    expect(periodWindow(period, 1_720)).toEqual({ spent: 20n, payments: 2, resetsAt: 1_721 });
  });

  it("is empty once every entry has left, whatever the history still holds", () => {
    expect(periodWindow(period, 1_722)).toEqual({ spent: 0n, payments: 0, resetsAt: null });
  });

  it("is empty with no history", () => {
    expect(periodWindow({ length: 720, history: [] }, 5)).toEqual({
      spent: 0n,
      payments: 0,
      resetsAt: null,
    });
  });
});
