import { readFileSync } from "node:fs";

/** Where `stellar contract build` writes the contract, from the repo root. */
export const POLICY_WASM = new URL(
  "../../target/wasm32v1-none/release/ambit_policy.wasm",
  import.meta.url,
);

/** Reads the built WASM. Run `stellar contract build` first. */
export const readPolicyWasm = (): Buffer => readFileSync(POLICY_WASM);
