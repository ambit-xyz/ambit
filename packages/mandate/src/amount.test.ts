import { describe, expect, it } from "vitest";
import { fromBaseUnits, toBaseUnits } from "./amount.js";

describe("toBaseUnits", () => {
  it.each([
    ["0", 7, 0n],
    ["1", 7, 10_000_000n],
    ["12.5", 7, 125_000_000n],
    ["0.0000001", 7, 1n],
    ["100.1234567", 7, 1_001_234_567n],
    ["922337203685.4775807", 7, 9_223_372_036_854_775_807n],
    ["12.5", 6, 12_500_000n],
    ["3", 0, 3n],
  ])("%s with %i decimals → %s", (amount, decimals, units) => {
    expect(toBaseUnits(amount, decimals)).toBe(units);
  });

  it("refuses more decimals than the base unit has", () => {
    expect(() => toBaseUnits("0.00000001", 7)).toThrow("more than 7 decimals");
    expect(() => toBaseUnits("0.5", 0)).toThrow("more than 0 decimals");
  });

  it.each(["-1", "1e3", "01", "1.", ".5", "", " 1"])("refuses %j", (amount) => {
    expect(() => toBaseUnits(amount, 7)).toThrow("invalid amount");
  });
});

describe("fromBaseUnits", () => {
  it.each([
    [205000000n, 7, "20.5"],
    [1n, 7, "0.0000001"],
    [0n, 7, "0"],
    [-15n, 1, "-1.5"],
    [42n, 0, "42"],
  ])("%s with %i decimals is %s", (units, decimals, amount) => {
    expect(fromBaseUnits(units, decimals)).toBe(amount);
  });

  it("round-trips with toBaseUnits", () => {
    for (const amount of ["0.1", "100", "17014118346046923173168730371588.4105727"]) {
      expect(fromBaseUnits(toBaseUnits(amount, 7), 7)).toBe(amount);
    }
  });
});
