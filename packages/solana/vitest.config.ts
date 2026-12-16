import { configDefaults, defineConfig } from "vitest/config";

// Tests that talk to Solana devnet run only with `pnpm test:devnet`, so `pnpm test` stays offline.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.devnet.test.ts"],
  },
});
