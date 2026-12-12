// Reads config/networks.json once the caller has parsed it. Core reads no files, so it also runs in
// the browser.
import { type AssetInfo, toBaseUnits } from "@ambit-xyz/mandate";
import type { ChainId } from "./chain.js";

/** The config file, as error messages name it. */
export const NETWORKS_FILE = "config/networks.json";

/** A plain JSON object: not null, not an array. */
export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** One network's entry. Its fields are typed by the chain package. */
export const networkEntry = (all: unknown, chain: ChainId): Record<string, unknown> => {
  const entry = isObject(all) ? all[chain] : undefined;
  if (!isObject(entry)) throw new Error(`${NETWORKS_FILE} has no entry for ${chain}`);
  return entry;
};

/** The value, or a throw naming the field when the config has not been filled for it. */
export const required = <T>(value: T | null, field: string, chain: ChainId): T => {
  if (value === null) throw new Error(`${NETWORKS_FILE}: ${chain}.${field} is not set`);
  return value;
};

/**
 * The assets an entry lists, keyed by symbol, with the fields every chain shares. An asset whose
 * `contract` is `null` is not deployed yet and is left out, so it is not supported. Fields only one
 * chain uses, such as a Stellar issuer, are left to the chain package.
 */
export const networkAssets = (entry: Record<string, unknown>): AssetInfo[] => {
  const assets = entry.assets;
  if (!isObject(assets)) throw new Error(`${NETWORKS_FILE}: assets is missing`);
  return Object.entries(assets).flatMap(([symbol, raw]): AssetInfo[] => {
    const bad = (field?: string) =>
      new Error(`${NETWORKS_FILE}: assets.${symbol}${field ? `.${field}` : ""} is not valid`);
    if (!isObject(raw)) throw bad();
    const { contract, decimals, pilotCap } = raw;
    if (contract !== null && (typeof contract !== "string" || contract === "")) {
      throw bad("contract");
    }
    if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0) {
      throw bad("decimals");
    }
    if (pilotCap !== undefined && !isValidAmount(pilotCap, decimals)) throw bad("pilotCap");
    if (contract === null) return [];
    const asset: AssetInfo = { symbol, contract, decimals };
    if (typeof pilotCap === "string") asset.pilotCap = pilotCap;
    return [asset];
  });
};

const isValidAmount = (value: unknown, decimals: number): boolean => {
  if (typeof value !== "string") return false;
  try {
    return toBaseUnits(value, decimals) > 0n;
  } catch {
    return false;
  }
};
