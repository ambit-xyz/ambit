import { networkAssets } from "@ambit/core";
import type { AssetInfo } from "@ambit/mandate";
import { StrKey } from "@stellar/stellar-sdk";

/** One `stellar:*` entry of config/networks.json, checked. `null` means not deployed yet. */
export type StellarNetworkConfig = {
  networkPassphrase: string;
  rpcUrl: string | null;
  friendbotUrl: string | null;
  /** The assets the network supports. Assets not deployed yet are left out. */
  assets: AssetInfo[];
  accountWasmHash: string | null;
  ambitPolicyWasmHash: string | null;
  verifiers: { ed25519: string | null; webauthn: string | null };
  policies: { spendingLimit: string | null; ambitPolicy: string | null };
};

type Check = (value: unknown) => boolean;

const isUrl: Check = (v) => {
  if (typeof v !== "string") return false;
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
};
const isHash: Check = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isContract: Check = (v) => typeof v === "string" && StrKey.isValidContract(v);
const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v);

const FIELDS: Record<string, Check> = {
  networkPassphrase: (v) => typeof v === "string" && v.length > 0,
  rpcUrl: nullable(isUrl),
  friendbotUrl: nullable(isUrl),
  accountWasmHash: nullable(isHash),
  ambitPolicyWasmHash: nullable(isHash),
};
const GROUPS = {
  verifiers: ["ed25519", "webauthn"],
  policies: ["spendingLimit", "ambitPolicy"],
} as const;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const FILE = "config/networks.json";

// An unknown field is refused, so a typo cannot leave a contract address unset without notice.
const checkKeys = (value: Record<string, unknown>, allowed: readonly string[], at: string) => {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${FILE}: unknown field ${at}${key}`);
  }
};

/** Checks one `stellar:*` entry, as `networkEntry` returns it from `@ambit/core`. */
export const stellarConfig = (entry: Record<string, unknown>): StellarNetworkConfig => {
  checkKeys(entry, [...Object.keys(FIELDS), ...Object.keys(GROUPS), "assets"], "");
  for (const [field, check] of Object.entries(FIELDS)) {
    if (!check(entry[field])) throw new Error(`${FILE}: ${field} is not valid`);
  }
  for (const [group, fields] of Object.entries(GROUPS)) {
    const value = entry[group];
    if (!isObject(value)) throw new Error(`${FILE}: ${group} is missing`);
    checkKeys(value, fields, `${group}.`);
    for (const field of fields) {
      if (!nullable(isContract)(value[field])) {
        throw new Error(`${FILE}: ${group}.${field} is not a contract address`);
      }
    }
  }
  const assets = networkAssets(entry);
  for (const asset of assets) {
    if (!StrKey.isValidContract(asset.contract)) {
      throw new Error(`${FILE}: assets.${asset.symbol}.contract is not a contract address`);
    }
  }
  return { ...(entry as Omit<StellarNetworkConfig, "assets">), assets };
};
