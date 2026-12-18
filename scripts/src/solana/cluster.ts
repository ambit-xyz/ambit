import { type ChainId, parseChainId } from "@ambit-xyz/core";
import { readNetworkEntry } from "../shared/networks.js";

/** The default network of every Solana script: devnet. */
export const DEVNET: ChainId = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

const MAINNET_REFERENCE = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

/** A Solana CAIP-2 reference is this many leading characters of the cluster's genesis hash. */
const REFERENCE_LENGTH = 32;

export interface SolanaNetwork {
  chain: ChainId;
  /** The cluster's name, which is also its folder among the key files. */
  cluster: string;
  rpcUrl: string;
  /** The key the program must be built with as `AMBIT_SIGNER`. */
  ambitSigner: string | null;
  /** `null` until the program is deployed on the cluster. */
  programId: string | null;
  binaryHash: string | null;
}

const stringOrNull = (value: unknown, field: string): string | null => {
  if (value === null || typeof value === "string") return value;
  throw new Error(`networks.json: ${field} must be a string or null`);
};

/** The RPC URL comes from `--rpc-url`, then `SOLANA_RPC_URL`, then config/networks.json. */
export const loadSolanaNetwork = (chain: ChainId, rpcUrl?: string): SolanaNetwork => {
  const { namespace, reference } = parseChainId(chain);
  if (namespace !== "solana") throw new Error(`${chain} is not a Solana network`);
  if (reference === MAINNET_REFERENCE) {
    throw new Error("mainnet deployment is disabled until the upgrade authority is decided");
  }

  const entry = readNetworkEntry(chain);
  const programs = (entry.programs ?? {}) as Record<string, unknown>;
  const url = rpcUrl ?? process.env.SOLANA_RPC_URL ?? stringOrNull(entry.rpcUrl, "rpcUrl");
  if (!url) throw new Error(`${chain} has no RPC URL: pass --rpc-url or set SOLANA_RPC_URL`);

  if (typeof entry.cluster !== "string") throw new Error(`networks.json: ${chain}.cluster missing`);

  return {
    chain,
    cluster: entry.cluster,
    rpcUrl: url,
    ambitSigner: stringOrNull(entry.ambitSigner, "ambitSigner"),
    programId: stringOrNull(programs.ambitAccount, "programs.ambitAccount"),
    binaryHash: stringOrNull(programs.ambitAccountBinaryHash, "programs.ambitAccountBinaryHash"),
  };
};

/** Stops when the RPC serves another cluster than the chain ID names. */
export const assertCluster = async (network: SolanaNetwork): Promise<void> => {
  const response = await fetch(network.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }),
  });
  const { result } = (await response.json()) as { result?: string };
  const expected = parseChainId(network.chain).reference;
  if (result?.slice(0, REFERENCE_LENGTH) !== expected) {
    throw new Error(`the RPC serves genesis ${result}, not the cluster of ${network.chain}`);
  }
};
