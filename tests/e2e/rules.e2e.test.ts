import {
  createRpc,
  ed25519ExternalSigner,
  getContextRulesCount,
  invoke,
  sym,
  u32,
} from "@ambit-xyz/stellar/low-level";
import { xdr } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { latestLedger, network } from "./chain.js";
import { createWorld, type World } from "./world.js";

// Rule changes: the agent cannot add, widen or remove rules, under its own rule or the owner's.
// The owner can.
const DEFAULT_RULE = 0;

describe("rule changes", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld(inject("config"), "Rule changes");
  });
  afterAll(() => w?.report());

  /** A Default rule with the agent as its only signer: full control of the account. */
  const takeOver = () => [
    xdr.ScVal.scvVec([sym("Default")]),
    xdr.ScVal.scvString("e2e-takeover"),
    xdr.ScVal.scvVoid(),
    xdr.ScVal.scvVec([ed25519ExternalSigner(w.asOwner.verifier, w.agent.publicKey())]),
    xdr.ScVal.scvMap([]),
  ];
  const state = async () => {
    const rpc = createRpc(w.config, network);
    const mandate = await w.adapter.readMandate(w.account, w.ruleRef);
    return {
      rules: await getContextRulesCount(rpc, w.account),
      validUntil: mandate?.validUntil?.position,
      installState: mandate?.installState,
    };
  };

  for (const [rule, ruleId] of [
    ["the mandate rule", () => w.ruleId],
    ["the owner's rule", () => DEFAULT_RULE],
  ] as const) {
    it(`refuses the agent's rule changes under ${rule}, on the ledger too`, async () => {
      const later = (await latestLedger(w.config)) + 1_000_000;
      const calls = [
        ["add_context_rule", takeOver()],
        ["update_context_rule_valid_until", [u32(w.ruleId), u32(later)]],
        ["remove_context_rule", [u32(w.ruleId)]],
      ] as const;
      for (const [fn, args] of calls) {
        await w.refused(
          { contract: w.account, fn, args: [...args], ruleIds: [ruleId()] },
          {
            label: `agent ${fn} under ${rule}`,
            from: "account",
            code: 3002,
            reason: "ruleNotApplicable",
            unchanged: state,
          },
        );
      }
    });
  }

  it("lets the owner add and remove a rule", async () => {
    const asOwner = (fn: string, args: xdr.ScVal[]) =>
      invoke({
        network,
        config: w.config,
        source: w.owner,
        contract: w.account,
        fn,
        args,
        signer: w.asOwner,
      });
    const added = await asOwner("add_context_rule", takeOver());
    if (!added.ok) throw new Error(`add_context_rule: ${added.error}`);
    w.note("owner add_context_rule", added.hash);
    const id = (added.returnValue as { id: number }).id;
    const removed = await asOwner("remove_context_rule", [u32(id)]);
    if (!removed.ok) throw new Error(`remove_context_rule: ${removed.error}`);
    w.note("owner remove_context_rule", removed.hash);
    expect(await getContextRulesCount(createRpc(w.config, network), w.account)).toBe(2);
  });
});
