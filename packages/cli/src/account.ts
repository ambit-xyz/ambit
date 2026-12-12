import { createAccount } from "@ambit-xyz/core";
import type { Deps } from "./io.js";
import {
  confirm,
  connect,
  listHashes,
  type NetworkOptions,
  networkOf,
  type Signing,
} from "./mandate.js";
import { ownerSigner } from "./owner.js";

/**
 * A new account for the owner, who is its only signer for managing mandates and pays the network
 * fee. It starts with no mandate and no funds. The mandate names it in `account`.
 */
export const accountCreate = async (opts: NetworkOptions & Signing, deps: Deps) => {
  const chain = await connect(networkOf(undefined, opts), opts, deps);
  const owner = await ownerSigner(opts, chain.network, chain.module, deps);
  deps.out(`A new account on ${chain.network}, managed only by the owner ${owner.address}.`);
  deps.out(
    "The owner signs its creation and pays the network fee. It starts with no mandate and no funds.",
  );
  await confirm("Create this account?", opts.yes, deps);
  const { account, txHashes } = await createAccount(chain.adapter, owner);
  deps.out(`Created account ${account} on ${chain.network}.`);
  deps.out(listHashes("Transactions", txHashes));
  deps.out("");
  deps.out(
    `Name it in the "account" field of a mandate. The agent pays from this account, so send it`,
  );
  deps.out("the funds the agent may spend; Ambit never holds them.");
};
