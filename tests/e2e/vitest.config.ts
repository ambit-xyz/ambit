import { defineConfig } from "vitest/config";

// Every case waits for testnet ledgers, some for minutes, so files run side by side. Each file
// builds its own account and keys; the contracts come from the global setup.
export default defineConfig({
  test: {
    include: ["*.e2e.test.ts"],
    globalSetup: ["setup.ts"],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    maxWorkers: 6,
  },
});
