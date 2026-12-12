import { profileCovers } from "@ambit-xyz/mandate";
import { describe, expect, it } from "vitest";
import { stellarProfile } from "../src/profile.js";

const ACCOUNT = "GCIH3MURWFMXVT6IDMJLGMJETA5C7YRFIJ6ETUJL372UCJAVU35VN7RI";
const CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

describe("Stellar profile", () => {
  it.each(["stellar:testnet", "stellar:pubnet"])("covers %s", (id) => {
    expect(profileCovers(stellarProfile, id)).toBe(true);
  });

  it.each(["stellar:futurenet", "eip155:1"])("does not cover %s", (id) => {
    expect(profileCovers(stellarProfile, id)).toBe(false);
  });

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

  it("refuses a wrong checksum, length or character", () => {
    for (const bad of [
      `${ACCOUNT.slice(0, -1)}A`,
      ACCOUNT.slice(0, -1),
      ACCOUNT.toLowerCase(),
      `${CONTRACT.slice(0, -1)}B`,
      CONTRACT.toLowerCase(),
    ]) {
      expect(stellarProfile.isPayee(bad)).toBe(false);
    }
  });
});
