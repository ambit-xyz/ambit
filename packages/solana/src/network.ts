import { type AssetInfo, toBaseUnits } from "@ambit-xyz/mandate";
import { isAddress } from "@solana/kit";

const NETWORKS_FILE = "config/networks.json";

/** One `solana:*` entry of config/networks.json, checked. `null` means not deployed yet. */
export type SolanaNetworkConfig = {
  cluster: string;
  rpcUrl: string | null;
  /**
   * The key that signs every payment under a mandate, next to the agent's. It is the
   * `AMBIT_SIGNER` the program was built with for the network, which refuses any other.
   */
  ambitSigner: string | null;
  assets: AssetInfo[];
  programs: { ambitAccount: string | null; ambitAccountBinaryHash: string | null };
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (field: string): never => {
  throw new Error(`${NETWORKS_FILE}: ${field} is not valid`);
};

// An unknown field is refused, so a typo cannot leave an address unset without notice.
const checkKeys = (value: Record<string, unknown>, allowed: readonly string[], at: string) => {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${NETWORKS_FILE}: unknown field ${at}${key}`);
  }
};

const isHttpsUrl = (value: unknown): boolean => {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

const isAmount = (value: unknown, decimals: number): boolean => {
  if (typeof value !== "string") return false;
  try {
    return toBaseUnits(value, decimals) > 0n;
  } catch {
    return false;
  }
};

const readAsset = (symbol: string, raw: unknown): AssetInfo[] => {
  const at = `assets.${symbol}`;
  if (!isObject(raw)) return fail(at);
  checkKeys(raw, ["contract", "decimals", "pilotCap"], `${at}.`);
  const { contract, decimals, pilotCap } = raw;
  if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0) {
    return fail(`${at}.decimals`);
  }
  if (pilotCap !== undefined && !isAmount(pilotCap, decimals)) return fail(`${at}.pilotCap`);
  if (contract === null) return [];
  if (typeof contract !== "string" || !isAddress(contract)) return fail(`${at}.contract`);
  return [{ symbol, contract, decimals, ...(typeof pilotCap === "string" ? { pilotCap } : {}) }];
};

export const solanaConfig = (entry: unknown): SolanaNetworkConfig => {
  if (!isObject(entry)) return fail("the network entry");
  checkKeys(entry, ["cluster", "rpcUrl", "ambitSigner", "assets", "programs"], "");

  const { cluster, rpcUrl, ambitSigner, assets, programs } = entry;
  if (typeof cluster !== "string" || cluster === "") return fail("cluster");
  if (rpcUrl !== null && !isHttpsUrl(rpcUrl)) return fail("rpcUrl");
  if (ambitSigner !== null && !(typeof ambitSigner === "string" && isAddress(ambitSigner))) {
    return fail("ambitSigner");
  }
  if (!isObject(assets)) return fail("assets");
  if (!isObject(programs)) return fail("programs");
  checkKeys(programs, ["ambitAccount", "ambitAccountBinaryHash"], "programs.");

  const { ambitAccount, ambitAccountBinaryHash } = programs;
  if (ambitAccount !== null && !(typeof ambitAccount === "string" && isAddress(ambitAccount))) {
    return fail("programs.ambitAccount");
  }
  if (
    ambitAccountBinaryHash !== null &&
    !(typeof ambitAccountBinaryHash === "string" && /^[0-9a-f]{64}$/.test(ambitAccountBinaryHash))
  ) {
    return fail("programs.ambitAccountBinaryHash");
  }

  return {
    cluster,
    rpcUrl: rpcUrl as string | null,
    ambitSigner,
    assets: Object.entries(assets).flatMap(([symbol, raw]) => readAsset(symbol, raw)),
    programs: { ambitAccount, ambitAccountBinaryHash },
  };
};
