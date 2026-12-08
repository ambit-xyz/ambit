import { describe, expect, it } from "vitest";
import type { ChainModule } from "./module.js";
import { chainModuleFor } from "./module.js";

const fake = (namespace: string) =>
  ({
    namespace,
    createAdapter: () => ({}),
    signerFromSecret: () => ({}),
  }) as unknown as ChainModule;

describe("chainModuleFor", () => {
  const modules = [fake("stellar"), fake("solana")];

  it("picks the module by the network's namespace", () => {
    expect(chainModuleFor(modules, "stellar:testnet").namespace).toBe("stellar");
    expect(chainModuleFor(modules, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp").namespace).toBe(
      "solana",
    );
  });

  it("refuses a network no module serves, or a bad ID", () => {
    expect(() => chainModuleFor(modules, "eip155:1")).toThrow("no chain package for eip155:1");
    expect(() => chainModuleFor(modules, "testnet")).toThrow("not a CAIP-2 chain ID");
  });
});
