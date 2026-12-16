import { profileCovers } from "@ambit-xyz/mandate";
import { describe, expect, it } from "vitest";
import { SOLANA_DEVNET, SOLANA_MAINNET, solanaProfile } from "../src/profile.js";

const USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

describe("Solana profile", () => {
  it.each([SOLANA_DEVNET, SOLANA_MAINNET])("covers %s", (id) => {
    expect(profileCovers(solanaProfile, id)).toBe(true);
  });

  it.each(["solana:devnet", "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z", "stellar:testnet"])(
    "does not cover %s",
    (id) => {
      expect(profileCovers(solanaProfile, id)).toBe(false);
    },
  );

  it("has the Solana limits", () => {
    expect(solanaProfile.maxBaseUnits).toBe(2n ** 64n - 1n);
    expect(solanaProfile.pilotNetworks).toEqual(["5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"]);
  });

  it("accepts a 32-byte base58 public key in every address field", () => {
    expect(solanaProfile.isAccount(USDC_MINT)).toBe(true);
    expect(solanaProfile.isAsset(USDC_MINT)).toBe(true);
    expect(solanaProfile.isPayee(USDC_MINT)).toBe(true);
    expect(solanaProfile.isSigner("ed25519", USDC_MINT)).toBe(true);
  });

  it("accepts only ed25519 signers", () => {
    expect(solanaProfile.isSigner("secp256r1", USDC_MINT)).toBe(false);
  });

  it("refuses what does not decode to 32 bytes, and another chain's address", () => {
    for (const bad of [
      "",
      USDC_MINT.slice(0, 30),
      `${USDC_MINT}${USDC_MINT}`,
      USDC_MINT.replace("z", "0"),
      "GCIH3MURWFMXVT6IDMJLGMJETA5C7YRFIJ6ETUJL372UCJAVU35VN7RI",
      "0x0000000000000000000000000000000000000001",
    ]) {
      expect(solanaProfile.isPayee(bad)).toBe(false);
    }
  });
});
