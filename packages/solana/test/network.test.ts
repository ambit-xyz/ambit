import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { solanaConfig } from "../src/network.js";
import { SOLANA_DEVNET } from "../src/profile.js";

const networks = JSON.parse(
  readFileSync(new URL("../../../config/networks.json", import.meta.url), "utf8"),
) as Record<string, Record<string, unknown>>;
const devnet = networks[SOLANA_DEVNET] as Record<string, unknown>;

const { ambitSigner: _, ...withoutAmbitSigner } = devnet;

describe("solanaConfig", () => {
  it("reads the devnet entry of config/networks.json", () => {
    const config = solanaConfig(devnet);
    expect(config.cluster).toBe("devnet");
    expect(config.assets).toEqual([
      { symbol: "USDC", contract: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", decimals: 6 },
    ]);
    expect(config.programs.ambitAccount).toBe("AWaTJxjsVFv7txTpTtbjoW8m4ztMD79NeNHfF3fSZTEq");
  });

  it("names the Ambit signer the program is built with for devnet", () => {
    const constants = readFileSync(
      new URL("../../../contracts/solana/ambit-account/src/common/constant.rs", import.meta.url),
      "utf8",
    );
    const devnetBuild =
      /#\[cfg\(feature = "devnet"\)\]\s*pub const AMBIT_SIGNER: Pubkey = pubkey!\("(\w+)"\);/;
    expect(solanaConfig(devnet).ambitSigner).toBe(devnetBuild.exec(constants)?.[1]);
  });

  it("accepts a network without an Ambit signer yet", () => {
    expect(solanaConfig({ ...devnet, ambitSigner: null }).ambitSigner).toBeNull();
  });

  it("leaves out an asset that is not deployed and keeps a pilot cap", () => {
    const config = solanaConfig({
      ...devnet,
      assets: {
        USDC: { contract: null, decimals: 6 },
        EURC: {
          contract: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
          decimals: 6,
          pilotCap: "50",
        },
      },
    });
    expect(config.assets.map((a) => [a.symbol, a.pilotCap])).toEqual([["EURC", "50"]]);
  });

  it("accepts a network the program is not deployed on yet", () => {
    const programs = { ambitAccount: null, ambitAccountBinaryHash: null };
    expect(solanaConfig({ ...devnet, rpcUrl: null, programs }).programs).toEqual(programs);
  });

  it.each([
    ["an unknown field", { ...devnet, rpcURL: "https://example.org" }, "unknown field rpcURL"],
    ["an unknown program", { ...devnet, programs: { ambitAcount: null } }, "programs.ambitAcount"],
    ["a plain http RPC", { ...devnet, rpcUrl: "http://example.org" }, "rpcUrl"],
    ["an Ambit signer that is no address", { ...devnet, ambitSigner: "x" }, "ambitSigner"],
    ["an entry that does not say what its Ambit signer is", withoutAmbitSigner, "ambitSigner"],
    [
      "a program ID that is no address",
      { ...devnet, programs: { ambitAccount: "x", ambitAccountBinaryHash: null } },
      "programs.ambitAccount",
    ],
    [
      "a mint that is no address",
      { ...devnet, assets: { USDC: { contract: "CBIELTK6", decimals: 6 } } },
      "assets.USDC.contract",
    ],
    ["a Stellar entry", networks["stellar:testnet"], "unknown field"],
  ])("refuses %s", (_, entry, message) => {
    expect(() => solanaConfig(entry)).toThrow(message);
  });
});
