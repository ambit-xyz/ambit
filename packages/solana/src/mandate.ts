import type { AssetInfo, ChainId, Period } from "@ambit-xyz/mandate";
import { bytesToHex } from "@noble/hashes/utils.js";
import { unwrapOption } from "@solana/kit";
import { PERIOD_SECONDS } from "./compile.js";
import type { ContextRule, PayeesPolicy, SpendingLimitPolicy } from "./generated/index.js";

/** Spends the program keeps inside one window. A rule that reaches it refuses until one ages out. */
export const MAX_PERIOD_PAYMENTS = 256;

export type OnChainPeriod = {
  /** Base units. */
  limit: bigint;
  seconds: number;
  mandatePeriod?: Period;
  /** Base units a payment made at `readAt` would count as already spent. */
  spent: bigint;
  payments: number;
  maxPayments: number;
};

export type OnChainMandate = {
  chain: ChainId;
  account: string;
  ruleId: number;
  name: string;
  /** 64 hex characters. */
  mandateHash: string;
  /** Agent public keys. Passkey signers are left out: they are not agents. */
  agents: string[];
  /** Wallet addresses. A payment goes to a token account one of them owns. */
  payees: string[];
  asset: { symbol: string; contract: string };
  decimals: number;
  /** Base units. */
  maxPerPayment: bigint;
  period: OnChainPeriod | null;
  /** Unix seconds, inclusive. */
  validUntil: number;
  expired: boolean;
  /** What the account's vault holds of the asset, in base units. */
  balance: bigint;
  /** The cluster's time the mandate was read at, in Unix seconds. */
  readAt: number;
};

const payeesPolicy = (rule: ContextRule): PayeesPolicy | null =>
  rule.policies.flatMap((p) => (p.__kind === "Payees" ? [p.fields[0]] : []))[0] ?? null;

const spendingLimitPolicy = (rule: ContextRule): SpendingLimitPolicy | null =>
  rule.policies.flatMap((p) => (p.__kind === "SpendingLimit" ? [p.fields[0]] : []))[0] ?? null;

export const spendsInWindow = (policy: SpendingLimitPolicy, now: number) =>
  policy.history.filter((spend) => spend.at > BigInt(now - policy.periodSeconds));

const mandatePeriodOf = (seconds: number): Period | undefined =>
  (Object.keys(PERIOD_SECONDS) as Period[]).find((period) => PERIOD_SECONDS[period] === seconds);

const textOf = (name: Uint8Array): string => {
  const end = name.indexOf(0);
  return new TextDecoder().decode(end === -1 ? name : name.subarray(0, end));
};

const periodOf = (policy: SpendingLimitPolicy, now: number): OnChainPeriod => {
  const mandatePeriod = mandatePeriodOf(policy.periodSeconds);
  const spends = spendsInWindow(policy, now);
  return {
    limit: policy.limit,
    seconds: policy.periodSeconds,
    ...(mandatePeriod ? { mandatePeriod } : {}),
    spent: spends.reduce((total, spend) => total + spend.amount, 0n),
    payments: spends.length,
    maxPayments: MAX_PERIOD_PAYMENTS,
  };
};

export type MandateReadContext = {
  network: ChainId;
  assets: readonly AssetInfo[];
  /** The cluster's time, in Unix seconds. */
  now: number;
  /** Vault balance by mint, in base units. */
  balances: ReadonlyMap<string, bigint>;
};

/**
 * The mandate a rule holds, or null when the rule is not one: an owner rule, a rule without a
 * payee list, or a rule on an asset the network does not list.
 */
export const toOnChainMandate = (
  rule: ContextRule,
  { network, assets, now, balances }: MandateReadContext,
): OnChainMandate | null => {
  const payees = payeesPolicy(rule);
  const end = unwrapOption(rule.validUntil);
  if (rule.context.__kind !== "Token" || payees === null || end === null) return null;
  const { mint } = rule.context;
  const asset = assets.find((a) => a.contract === mint);
  if (!asset) return null;

  const limit = spendingLimitPolicy(rule);
  const validUntil = Number(end);
  return {
    chain: network,
    account: rule.smartAccount,
    ruleId: rule.id,
    name: textOf(new Uint8Array(rule.name)),
    mandateHash: bytesToHex(new Uint8Array(payees.mandateHash)),
    agents: rule.signers.flatMap((s) => (s.__kind === "Ed25519" ? [s.fields[0]] : [])),
    payees: [...payees.payees],
    asset: { symbol: asset.symbol, contract: asset.contract },
    decimals: asset.decimals,
    maxPerPayment: payees.maxPerPayment,
    period: limit && periodOf(limit, now),
    validUntil,
    expired: now > validUntil,
    balance: balances.get(mint) ?? 0n,
    readAt: now,
  };
};
