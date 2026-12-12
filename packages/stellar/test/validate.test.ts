import { readdirSync, readFileSync } from "node:fs";
import {
  type AssetInfo,
  type Mandate,
  type ValidationContext,
  validateMandate,
} from "@ambit-xyz/mandate";
import { describe, expect, it } from "vitest";
import { stellarProfile } from "../src/profile.js";

const FIXTURES = new URL("../../../tests/fixtures/mandates/", import.meta.url);

// Fixed inputs so the fixtures never expire. The stellar:pubnet asset contract is a test value
// here, the real one comes from the network config.
const NOW = new Date("2026-11-20T00:00:00Z");
const ASSETS: Record<string, AssetInfo[]> = {
  "stellar:testnet": [
    {
      symbol: "USDC",
      contract: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      decimals: 7,
    },
  ],
  "stellar:pubnet": [
    {
      symbol: "USDC",
      contract: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      decimals: 7,
      pilotCap: "100",
    },
  ],
};

const ctxFor = (mandate: unknown): ValidationContext => {
  const given = (mandate as { network?: string }).network ?? "";
  const network = given in ASSETS ? given : "stellar:testnet";
  return { network, assets: ASSETS[network] as AssetInfo[], now: NOW, profile: stellarProfile };
};

const load = (dir: "valid" | "invalid") =>
  readdirSync(new URL(dir, FIXTURES))
    .filter((file) => file.endsWith(".json"))
    .map((file) => ({
      file,
      // File name is `<expectedCode>.<description>.json` for invalid fixtures.
      expected: file.split(".")[0],
      mandate: JSON.parse(readFileSync(new URL(`${dir}/${file}`, FIXTURES), "utf8")) as unknown,
    }));

describe("valid fixtures", () => {
  it.each(load("valid"))("$file passes", ({ mandate }) => {
    expect(validateMandate(mandate, ctxFor(mandate))).toEqual({ ok: true, mandate });
  });
});

describe("invalid fixtures", () => {
  it.each(load("invalid"))("$file fails with $expected only", ({ mandate, expected }) => {
    const result = validateMandate(mandate, ctxFor(mandate));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect([...new Set(result.errors.map((e) => e.code))]).toEqual([expected]);
  });
});

describe("validateMandate", () => {
  const basic = load("valid").find((f) => f.file === "basic.json")?.mandate;

  it("refuses a mandate for another network", () => {
    const result = validateMandate(basic, { ...ctxFor(basic), network: "stellar:pubnet" });
    expect(result.ok ? [] : result.errors.map((e) => e.code)).toContain("networkMismatch");
  });

  it("reports a start after the end before an end in the past", () => {
    const mandate = {
      ...(basic as object),
      validFrom: "2026-11-10T00:00:00Z",
      validUntil: "2026-11-05T00:00:00Z",
    };
    const result = validateMandate(mandate, ctxFor(mandate));
    expect(result.ok ? [] : result.errors.map((e) => e.code)).toEqual(["endBeforeStart"]);
  });

  it("names the field in the error", () => {
    const result = validateMandate({ ...(basic as object), extra: 1 }, ctxFor(basic));
    expect(result).toEqual({
      ok: false,
      errors: [
        {
          code: "unknownField",
          path: "extra",
          message: "Field `extra` is not part of the mandate format.",
        },
      ],
    });
  });

  const codes = (input: unknown, ctx: ValidationContext) => {
    const result = validateMandate(input, ctx);
    return result.ok ? [] : result.errors.map((e) => e.code);
  };
  const mainnet = load("valid").find((f) => f.file.startsWith("mainnet-"))?.mandate as Mandate;
  const withAsset = (ctx: ValidationContext, change: Partial<AssetInfo>): ValidationContext => ({
    ...ctx,
    assets: ctx.assets.map((a) => ({ ...a, ...change })),
  });

  it("accepts any asset the network lists", () => {
    const eurc = load("invalid").find((f) => f.file.startsWith("assetNotSupported."))?.mandate;
    const contract = (eurc as Mandate).asset.contract;
    const ctx = { ...ctxFor(eurc), assets: [{ symbol: "EURC", contract, decimals: 7 }] };
    expect(validateMandate(eurc, ctx).ok).toBe(true);
  });

  it("refuses an asset the network does not list", () => {
    expect(codes(basic, { ...ctxFor(basic), assets: [] })).toEqual(["assetNotSupported"]);
  });

  it("uses the asset's decimals", () => {
    const sixDecimals = withAsset(ctxFor(basic), { decimals: 6 });
    expect(validateMandate(basic, sixDecimals).ok).toBe(true);
    const tiny = {
      ...(basic as Mandate),
      limits: { ...(basic as Mandate).limits, maxPerPayment: "0.0000001" },
    };
    expect(codes(tiny, sixDecimals)).toEqual(["schema"]);
  });

  it("applies the asset's own pilot cap, with the cap and asset in the message", () => {
    const result = validateMandate(mainnet, withAsset(ctxFor(mainnet), { pilotCap: "50" }));
    expect(result.ok ? [] : result.errors).toEqual([
      {
        code: "pilotCap",
        path: "limits.maxPerPeriod",
        message:
          "During the pilot a mandate can allow at most 50 USDC per period on the main network.",
      },
    ]);
  });

  it("refuses an asset without a pilot cap on a pilot network", () => {
    const { pilotCap: _, ...uncapped } = ctxFor(mainnet).assets[0] as AssetInfo;
    expect(codes(mainnet, { ...ctxFor(mainnet), assets: [uncapped] })).toEqual([
      "assetNotSupported",
    ]);
  });

  it("refuses input that is not an object", () => {
    expect(validateMandate("not a mandate", ctxFor({})).ok).toBe(false);
    expect(validateMandate(null, ctxFor({})).ok).toBe(false);
  });
});
