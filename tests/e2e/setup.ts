// Deploys the contracts a run needs, fresh: the stock account code, the stock ed25519 verifier
// and spending limit (from the WASM files kept in contracts/stellar/ambit-policy/testdata), and
// ambit-policy as built from this checkout by `stellar contract build`. Test files get the
// resulting config through `inject("config")`.
import { readFileSync } from "node:fs";
import type { StellarNetworkConfig } from "@ambit-xyz/stellar";
import { deployPolicy, sha256Hex } from "@ambit-xyz/stellar/low-level";
import { Keypair, Operation } from "@stellar/stellar-sdk";
import type { TestProject } from "vitest/node";
import { endpoints, explorer, fund, network, record, send } from "./chain.js";

declare module "vitest" {
  export interface ProvidedContext {
    config: StellarNetworkConfig;
  }
}

const wasm = (path: string) => {
  const url = new URL(`../../${path}`, import.meta.url);
  try {
    return readFileSync(url);
  } catch {
    throw new Error(`${path} is missing. Run \`stellar contract build\` first.`);
  }
};

export default async function setup(project: TestProject) {
  const base = endpoints();
  const deployer = Keypair.random();
  await fund(base, deployer.publicKey());

  const accountWasm = wasm("contracts/stellar/ambit-policy/testdata/oz_smart_account.wasm");
  const upload = await send(base, deployer, [Operation.uploadContractWasm({ wasm: accountWasm })]);
  const deploy = (path: string) =>
    deployPolicy({ network, config: base, source: deployer, wasm: wasm(path) });
  const verifier = await deploy("contracts/stellar/ambit-policy/testdata/oz_ed25519_verifier.wasm");
  const spendingLimit = await deploy(
    "contracts/stellar/ambit-policy/testdata/oz_spending_limit.wasm",
  );
  const ambitPolicy = await deploy("target/wasm32v1-none/release/ambit_policy.wasm");

  const config: StellarNetworkConfig = {
    ...base,
    accountWasmHash: sha256Hex(accountWasm),
    ambitPolicyWasmHash: ambitPolicy.wasmHash,
    verifiers: { ed25519: verifier.address, webauthn: null },
    policies: { spendingLimit: spendingLimit.address, ambitPolicy: ambitPolicy.address },
  };
  record("## Contracts deployed for this run\n");
  record(`- account WASM \`${config.accountWasmHash}\`: [upload](${explorer(upload.txHash)})`);
  for (const [name, d] of Object.entries({ verifier, spendingLimit, ambitPolicy })) {
    record(`- ${name} \`${d.address}\`: [deploy](${explorer(d.deployTx)})`);
  }
  record("");
  project.provide("config", config);
}
