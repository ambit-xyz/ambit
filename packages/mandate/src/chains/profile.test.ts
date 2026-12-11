import { describe, expect, it } from "vitest";
import { type ChainProfile, profileCovers, splitChainId } from "./profile.js";

const profile: ChainProfile = {
  namespace: "demo",
  networks: ["main", "test"],
  pilotNetworks: [],
  maxBaseUnits: 100n,
  isAccount: () => true,
  isAsset: () => true,
  isSigner: () => true,
  isPayee: () => true,
};

describe("profileCovers", () => {
  it.each(["demo:main", "demo:test"])("covers %s", (id) => {
    expect(profileCovers(profile, id)).toBe(true);
  });

  it.each([
    ["another namespace", "stellar:main"],
    ["an unknown reference", "demo:other"],
    ["a reference without a namespace", "main"],
    ["bad syntax", "Demo:main"],
  ])("does not cover %s", (_, id) => {
    expect(profileCovers(profile, id)).toBe(false);
  });
});

describe("splitChainId", () => {
  it("splits a CAIP-2 ID", () => {
    expect(splitChainId("stellar:pubnet")).toEqual({ namespace: "stellar", reference: "pubnet" });
    expect(splitChainId("stellar")).toBeNull();
  });
});
