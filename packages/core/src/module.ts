import type { ChainProfile, Mandate } from "@ambit-xyz/mandate";
import type { ChainAdapter } from "./adapter.js";
import { type ChainId, parseChainId } from "./chain.js";
import type { OwnerSigner } from "./signer.js";

/**
 * Everything an app needs from one chain package, behind one object. An app keeps a list of these
 * and picks one by the network's CAIP-2 namespace, so adding a chain adds one entry to that list.
 */
export interface ChainModule {
  /** The CAIP-2 namespace this package serves, for example `stellar`. */
  readonly namespace: string;
  /** What a mandate's addresses and amounts look like on this chain, for `validateMandate`. */
  readonly profile: ChainProfile;
  /** An adapter for one network, from that network's entry of config/networks.json. */
  createAdapter(opts: {
    network: ChainId;
    entry: Record<string, unknown>;
    rpcUrl?: string;
  }): ChainAdapter;
  /** An owner signer from a secret in the chain's own format. */
  signerFromSecret(secret: string): OwnerSigner;
  /**
   * The chain's own key store, if it has a command line tool: `command` run with `args(name)`
   * prints the secret of the identity `name`. Only the command is given, so the package needs no
   * Node API: the app runs it.
   */
  readonly keyStore?: { command: string; args(name: string): string[] };
  /**
   * A new agent key: the signer a mandate names, and its secret in the chain's own format. Nothing
   * is kept: the caller stores the secret.
   */
  generateAgentKey(): { signer: Mandate["agent"]["signer"]; secret: string };
}

/** The module for a network, by its namespace. Throws if none of `modules` serves it. */
export const chainModuleFor = (modules: readonly ChainModule[], network: ChainId): ChainModule => {
  const { namespace } = parseChainId(network);
  const found = modules.find((m) => m.namespace === namespace);
  if (!found) throw new Error(`no chain package for ${network}`);
  return found;
};
