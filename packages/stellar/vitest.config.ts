import { configDefaults, defineConfig } from "vitest/config";

// Tests that talk to Stellar testnet run only with `pnpm test:testnet`, so `pnpm test` stays offline.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.testnet.test.ts"],
  },
});
