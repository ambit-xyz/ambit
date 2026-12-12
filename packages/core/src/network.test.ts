import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseChainId } from "./chain.js";
import { networkAssets, networkEntry, required } from "./network.js";

const config = JSON.parse(
  readFileSync(new URL("../../../config/networks.json", import.meta.url), "utf8"),
) as unknown;

describe("parseChainId", () => {
  it("splits a CAIP-2 ID", () => {
    expect(parseChainId("stellar:pubnet")).toEqual({ namespace: "stellar", reference: "pubnet" });
  });

  it.each(["testnet", "Stellar:testnet", "stellar:", ""])("refuses %j", (id) => {
    expect(() => parseChainId(id)).toThrow("not a CAIP-2 chain ID");
  });
});

describe("networkEntry", () => {
  it("reads the repo's networks.json by CAIP-2 ID", () => {
    expect(networkEntry(config, "stellar:testnet").networkPassphrase).toBe(
      "Test SDF Network ; September 2015",
    );
    expect(networkEntry(config, "stellar:pubnet").rpcUrl).toBeNull();
  });

  it.each(["testnet", "stellar:futurenet"])("has no entry for %s", (chain) => {
    expect(() => networkEntry(config, chain)).toThrow(`has no entry for ${chain}`);
  });

  it("refuses a file that is not an object", () => {
    expect(() => networkEntry(null, "stellar:testnet")).toThrow("has no entry");
  });
});

describe("required", () => {
  it("returns a set value and names a missing one", () => {
    expect(required("x", "rpcUrl", "stellar:testnet")).toBe("x");
    expect(() => required(null, "rpcUrl", "stellar:pubnet")).toThrow(
      "config/networks.json: stellar:pubnet.rpcUrl is not set",
    );
  });
});

describe("networkAssets", () => {
  it("lists the testnet assets with the fields every chain shares", () => {
    expect(networkAssets(networkEntry(config, "stellar:testnet"))).toEqual([
      {
        symbol: "USDC",
        contract: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
        decimals: 7,
      },
    ]);
  });

  it("leaves out an asset that is not deployed yet", () => {
    expect(networkAssets(networkEntry(config, "stellar:pubnet"))).toEqual([]);
  });

  it("keeps the pilot cap and any number of assets", () => {
    const entry = {
      assets: {
        USDC: { contract: "C1", decimals: 7, pilotCap: "100" },
        EURC: { issuer: "G1", contract: "C2", decimals: 7 },
      },
    };
    expect(networkAssets(entry)).toEqual([
      { symbol: "USDC", contract: "C1", decimals: 7, pilotCap: "100" },
      { symbol: "EURC", contract: "C2", decimals: 7 },
    ]);
  });

  it.each([
    ["no asset list", {}, "assets is missing"],
    ["an asset that is not an object", { assets: { USDC: 1 } }, "assets.USDC is not valid"],
    ["a missing decimals", { assets: { USDC: { contract: "C1" } } }, "assets.USDC.decimals"],
    ["a negative decimals", { assets: { USDC: { contract: "C1", decimals: -1 } } }, "decimals"],
    ["an empty contract", { assets: { USDC: { contract: "", decimals: 7 } } }, "contract"],
    [
      "a numeric pilot cap",
      { assets: { USDC: { contract: "C1", decimals: 7, pilotCap: 100 } } },
      "pilotCap",
    ],
    [
      "a pilot cap with too many decimals",
      { assets: { USDC: { contract: "C1", decimals: 2, pilotCap: "0.001" } } },
      "pilotCap",
    ],
    [
      "a zero pilot cap",
      { assets: { USDC: { contract: "C1", decimals: 7, pilotCap: "0" } } },
      "pilotCap",
    ],
  ])("refuses %s", (_, entry, message) => {
    expect(() => networkAssets(entry as Record<string, unknown>)).toThrow(message);
  });
});
