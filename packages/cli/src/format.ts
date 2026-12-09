import { type ChainPosition, type OnChainMandate, periodWindow } from "@ambit/core";
import type { Mandate, Period } from "@ambit/mandate";

/** Base units as a decimal amount: 205000000n with 7 decimals is "20.5". */
export const formatUnits = (amount: bigint, decimals: number): string => {
  const sign = amount < 0n ? "-" : "";
  const abs = amount < 0n ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const fraction = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${sign}${abs / base}${fraction ? `.${fraction}` : ""}`;
};

const PER: Record<Period, string> = {
  "1h": "per hour",
  "1d": "per day",
  "7d": "per 7 days",
  "30d": "per 30 days",
};

/** A mandate whose end has passed. The rule stays on the chain but no longer applies. */
export const isExpired = (m: OnChainMandate, at: ChainPosition) =>
  m.validUntil !== null && m.validUntil.position < at.position;

/** Two aligned columns. A list value takes one line per item. */
const table = (rows: [string, string | string[]][]) =>
  rows
    .flatMap(([label, value]) =>
      (Array.isArray(value) ? value : [value]).map(
        (v, i) => `  ${(i === 0 ? label : "").padEnd(13)} ${v}`,
      ),
    )
    .join("\n");

/** The mandate file, in words, before it is signed. */
export const describeMandate = (m: Mandate, hash: string) =>
  table([
    ["Mandate", m.id],
    ["Hash", hash],
    ["Network", m.network],
    ["Account", m.account],
    ["Agent", `${m.agent.label} ${m.agent.signer.publicKey}`],
    ["Asset", `${m.asset.symbol} ${m.asset.contract}`],
    ["Per payment", `at most ${m.limits.maxPerPayment} ${m.asset.symbol}`],
    ["Per period", `at most ${m.limits.maxPerPeriod} ${m.asset.symbol} ${PER[m.limits.period]}`],
    ["Payees", m.payees],
    ...(m.validFrom ? [["Valid from", m.validFrom] as [string, string]] : []),
    // The chain counts time in blocks, not seconds.
    ["Valid until", `about ${m.validUntil}`],
    ["Description", m.description],
  ]);

/** A mandate as the chain holds it. `localHash` is the hash of the file it is compared with. */
export const describeOnChain = (m: OnChainMandate, at: ChainPosition, localHash?: string) => {
  const amount = (v: bigint) => `${formatUnits(v, m.decimals)} ${m.asset.symbol}`;
  const hash =
    localHash === undefined
      ? m.mandateHash
      : m.mandateHash === localHash
        ? `${m.mandateHash} (matches the file)`
        : `${m.mandateHash} (does NOT match the file, whose hash is ${localHash})`;
  const end = m.validUntil;
  return table([
    ["Rule", `${m.ruleRef} on ${m.account} (${m.chain})`],
    ["Hash", hash],
    [
      "State",
      m.installState === "complete"
        ? "complete"
        : "incomplete: the period cap is missing. Revoke this mandate and create it again.",
    ],
    ["Agents", m.agents],
    ["Asset", `${m.asset.symbol} ${m.asset.contract}`],
    ["Per payment", `at most ${amount(m.maxPerPayment)}`],
    [
      "Per period",
      m.period
        ? `at most ${amount(m.period.limit)} per ${m.period.length} ${m.period.lengthUnit}s, ` +
          // The window a payment would see now: it runs in the next position, as `check` assumes.
          `${amount(periodWindow(m.period, at.position + 1).spent)} spent in the current window`
        : "no cap",
    ],
    ["Payees", m.payees],
    [
      "Valid until",
      end === null
        ? "no end"
        : `${end.approxTime ? `about ${end.approxTime.replace(/\.000Z$/, "Z")}, ` : ""}${end.unit} ${end.position}` +
          (isExpired(m, at) ? " (expired)" : ""),
    ],
  ]);
};

/**
 * The mandate in the shape of an AP2 Intent Mandate, where the fields overlap. The caps and the
 * chain details have no AP2 field and go under `ambit`. A mapping, not a signed AP2 credential.
 */
export const toAp2 = (m: Mandate, hash: string) => ({
  natural_language_description: m.description,
  merchants: m.payees,
  intent_expiry: m.validUntil,
  ambit: {
    mandateHash: hash,
    version: m.version,
    id: m.id,
    network: m.network,
    account: m.account,
    agent: m.agent,
    asset: m.asset,
    limits: m.limits,
    ...(m.validFrom ? { validFrom: m.validFrom } : {}),
  },
});
