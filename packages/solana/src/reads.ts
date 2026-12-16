import { bytesToHex } from "@noble/hashes/utils.js";
import { type Address, address, fetchEncodedAccounts, type MaybeEncodedAccount } from "@solana/kit";
import { getSysvarClockDecoder, SYSVAR_CLOCK_ADDRESS } from "@solana/sysvars";
import { getTokenDecoder } from "@solana-program/token";
import { type ClientContext, COMMITMENT } from "./context.js";
import {
  AmbitAccountAccount,
  type ContextRule,
  getContextRuleDecoder,
  getSmartAccountDecoder,
  identifyAmbitAccountAccount,
  type SmartAccount,
} from "./generated/index.js";
import { type OnChainMandate, toOnChainMandate } from "./mandate.js";
import { ruleAddress, tokenAccountAddress, vaultAddress } from "./utils/address.js";

/** `getMultipleAccounts` takes at most this many addresses in one call. */
const ACCOUNTS_PER_CALL = 100;

export type SmartAccountInfo = {
  address: string;
  /** 64 hex characters. */
  accountId: string;
  vault: string;
  nextRuleId: number;
  defaultRuleCount: number;
};

const fetchAccounts = async (
  ctx: ClientContext,
  addresses: Address[],
): Promise<MaybeEncodedAccount[]> => {
  const calls: Promise<MaybeEncodedAccount[]>[] = [];
  for (let start = 0; start < addresses.length; start += ACCOUNTS_PER_CALL) {
    const chunk = addresses.slice(start, start + ACCOUNTS_PER_CALL);
    calls.push(fetchEncodedAccounts(ctx.rpc, chunk, { commitment: COMMITMENT }));
  }
  return (await Promise.all(calls)).flat();
};

const kindOf = (ctx: ClientContext, account: MaybeEncodedAccount | undefined) => {
  if (!account?.exists || account.programAddress !== ctx.programAddress) return null;
  try {
    return identifyAmbitAccountAccount(account.data);
  } catch {
    return null;
  }
};

const smartAccountOf = (ctx: ClientContext, account?: MaybeEncodedAccount): SmartAccount | null =>
  account?.exists && kindOf(ctx, account) === AmbitAccountAccount.SmartAccount
    ? getSmartAccountDecoder().decode(account.data)
    : null;

const ruleOf = (ctx: ClientContext, account?: MaybeEncodedAccount): ContextRule | null =>
  account?.exists && kindOf(ctx, account) === AmbitAccountAccount.ContextRule
    ? getContextRuleDecoder().decode(account.data)
    : null;

const vaultTokenAccounts = async (ctx: ClientContext, account: Address): Promise<Address[]> => {
  const vault = await vaultAddress(ctx.programAddress, account);
  return Promise.all(
    ctx.assets.map((asset) => tokenAccountAddress(address(asset.contract), vault)),
  );
};

const balancesOf = (ctx: ClientContext, tokenAccounts: MaybeEncodedAccount[]) =>
  new Map(
    ctx.assets.map((asset, i) => {
      const account = tokenAccounts[i];
      return [asset.contract, account?.exists ? getTokenDecoder().decode(account.data).amount : 0n];
    }),
  );

const clockTime = (clock: MaybeEncodedAccount | undefined): number => {
  if (!clock?.exists) throw new Error("the RPC did not return the Clock sysvar");
  return Number(getSysvarClockDecoder().decode(clock.data).unixTimestamp);
};

/** The cluster's time in Unix seconds: what the program compares end dates and windows with. */
export const clusterTime = async (ctx: ClientContext): Promise<number> => {
  const [clock] = await fetchAccounts(ctx, [SYSVAR_CLOCK_ADDRESS]);
  return clockTime(clock);
};

export const readAccount = async (
  ctx: ClientContext,
  account: string,
): Promise<SmartAccountInfo | null> => {
  const [fetched] = await fetchAccounts(ctx, [address(account)]);
  const decoded = smartAccountOf(ctx, fetched);
  if (!decoded) return null;
  return {
    address: account,
    accountId: bytesToHex(new Uint8Array(decoded.accountId)),
    vault: await vaultAddress(ctx.programAddress, address(account)),
    nextRuleId: decoded.nextRuleId,
    defaultRuleCount: decoded.defaultRuleCount,
  };
};

export const readMandate = async (
  ctx: ClientContext,
  account: string,
  ruleId: number,
): Promise<OnChainMandate | null> => {
  const [clock, fetched, ...tokenAccounts] = await fetchAccounts(ctx, [
    SYSVAR_CLOCK_ADDRESS,
    await ruleAddress(ctx.programAddress, address(account), ruleId),
    ...(await vaultTokenAccounts(ctx, address(account))),
  ]);
  const rule = ruleOf(ctx, fetched);
  if (!rule) return null;
  return toOnChainMandate(rule, {
    network: ctx.network,
    assets: ctx.assets,
    now: clockTime(clock),
    balances: balancesOf(ctx, tokenAccounts),
  });
};

type AccountRules = { rules: ContextRule[]; now: number; balances: Map<string, bigint> };

/**
 * Every rule the account still has. Rule IDs run from 0 to `nextRuleId` and are never reused, so
 * the rules are read by address, without an index of the program's accounts.
 */
const readRules = async (ctx: ClientContext, account: string): Promise<AccountRules | null> => {
  const info = await readAccount(ctx, account);
  if (!info) return null;
  const tokenAccounts = await vaultTokenAccounts(ctx, address(account));
  const ruleAddresses = await Promise.all(
    Array.from({ length: info.nextRuleId }, (_, id) =>
      ruleAddress(ctx.programAddress, address(account), id),
    ),
  );
  const [clock, ...rest] = await fetchAccounts(ctx, [
    SYSVAR_CLOCK_ADDRESS,
    ...tokenAccounts,
    ...ruleAddresses,
  ]);
  return {
    rules: rest.slice(tokenAccounts.length).flatMap((fetched) => ruleOf(ctx, fetched) ?? []),
    now: clockTime(clock),
    balances: balancesOf(ctx, rest.slice(0, tokenAccounts.length)),
  };
};

export const listRules = async (ctx: ClientContext, account: string): Promise<ContextRule[]> =>
  (await readRules(ctx, account))?.rules ?? [];

export const listMandates = async (
  ctx: ClientContext,
  account: string,
): Promise<OnChainMandate[]> => {
  const read = await readRules(ctx, account);
  if (!read) return [];
  const { rules, now, balances } = read;
  const { network, assets } = ctx;
  return rules.flatMap((rule) => toOnChainMandate(rule, { network, assets, now, balances }) ?? []);
};
