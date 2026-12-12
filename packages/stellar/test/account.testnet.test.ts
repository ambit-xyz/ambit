import { Keypair } from "@stellar/stellar-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createRpc,
  deployAccount,
  getContextRule,
  getContextRulesCount,
  getContractWasmHash,
} from "../src/low-level/index.js";
import { fundWithFriendbot, loadNetwork } from "./testnet.js";

// Every run deploys a fresh account with fresh keys. Nothing depends on a long-lived account.
const network = "stellar:testnet";
const config = loadNetwork(network);

describe("smart account deploy (testnet)", () => {
  const owner = Keypair.random();
  const source = Keypair.random();
  let account = "";
  // Reads after the deploy wait until the RPC has seen it.
  let read = { minLedger: 0 };

  beforeAll(async () => {
    await fundWithFriendbot(config, network, source.publicKey());
    const deployed = await deployAccount({
      network,
      config,
      source,
      ownerPublicKey: owner.publicKey(),
    });
    account = deployed.account;
    read = { minLedger: deployed.ledger };
  });

  it("runs the pinned account build", async () => {
    expect(await getContractWasmHash(createRpc(config, network), account, read)).toBe(
      config.accountWasmHash,
    );
  });

  it("has only the Default rule, with the owner as its one signer", async () => {
    const rpc = createRpc(config, network);
    expect(await getContextRulesCount(rpc, account, read)).toBe(1);
    const rule = await getContextRule(rpc, account, 0, read);
    expect(rule?.id).toBe(0);
    expect(rule?.contextType).toEqual({ kind: "Default" });
    expect(rule?.signers).toEqual([
      {
        kind: "External",
        verifier: config.verifiers.ed25519,
        keyData: owner.rawPublicKey().toString("hex"),
        publicKey: owner.publicKey(),
      },
    ]);
    expect(rule?.policies).toEqual([]);
    expect(rule?.validUntil).toBeNull();
  });
});
