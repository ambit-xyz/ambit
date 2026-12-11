import { describe, expect, it } from "vitest";
import { profileFor, splitChainId } from "./profile.js";
import { stellarProfile } from "./stellar.js";

const ACCOUNT = "GCIH3MURWFMXVT6IDMJLGMJETA5C7YRFIJ6ETUJL372UCJAVU35VN7RI";
const CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

describe("profileFor", () => {
  it.each(["stellar:testnet", "stellar:pubnet"])("finds the Stellar profile for %s", (id) => {
    expect(profileFor(id)).toBe(stellarProfile);
  });

  it.each([
    ["an unknown namespace", "eip155:1"],
    ["an unknown reference", "stellar:futurenet"],
    ["a reference without a namespace", "pubnet"],
    ["bad syntax", "Stellar:testnet"],
  ])("returns null for %s", (_, id) => {
    expect(profileFor(id)).toBeNull();
  });

  it("splits a CAIP-2 ID", () => {
    expect(splitChainId("stellar:pubnet")).toEqual({ namespace: "stellar", reference: "pubnet" });
    expect(splitChainId("stellar")).toBeNull();
  });
});

describe("Stellar profile", () => {
  it("has the Stellar limits", () => {
    expect(stellarProfile.maxBaseUnits).toBe(2n ** 127n - 1n);
    expect(stellarProfile.pilotNetworks).toEqual(["pubnet"]);
  });

  it("accepts a C-address as account and asset contract only", () => {
    expect(stellarProfile.isAccount(CONTRACT)).toBe(true);
    expect(stellarProfile.isAccount(ACCOUNT)).toBe(false);
    expect(stellarProfile.isAsset(CONTRACT)).toBe(true);
    expect(stellarProfile.isAsset(ACCOUNT)).toBe(false);
  });

  it("accepts an ed25519 G-address as signer only", () => {
    expect(stellarProfile.isSigner("ed25519", ACCOUNT)).toBe(true);
    expect(stellarProfile.isSigner("ed25519", CONTRACT)).toBe(false);
    expect(stellarProfile.isSigner("secp256k1", ACCOUNT)).toBe(false);
  });

  it("accepts G- and C-addresses as payees", () => {
    expect(stellarProfile.isPayee(ACCOUNT)).toBe(true);
    expect(stellarProfile.isPayee(CONTRACT)).toBe(true);
    expect(stellarProfile.isPayee("0x0000000000000000000000000000000000000001")).toBe(false);
  });
});
