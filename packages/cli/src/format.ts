import {
  type ChainPosition,
  isExpiredAt,
  type OnChainMandate,
  type Period as PeriodCap,
  periodWindow,
} from "@ambit-xyz/core";
import { fromBaseUnits, type Mandate, type Period } from "@ambit-xyz/mandate";

const PER: Record<Period, string> = {
  "1h": "per hour",
  "1d": "per day",
  "7d": "per 7 days",
  "30d": "per 30 days",
};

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
    ["Valid until", m.validUntil],
    ["Description", m.description],
  ]);

/**
 * An estimated time, to the minute. The chain counts positions, and turning one into a time is an
 * estimate that can be off by seconds or more, so seconds would claim too much.
 */
const approx = (time: string) => `about ${time.slice(0, 16)}Z`;

/** A period cap's window: its mandate period when it is one, and its length on the chain. */
const window = (p: PeriodCap) =>
  p.mandatePeriod
    ? `${PER[p.mandatePeriod]} (${p.length} ${p.lengthUnit}s)`
    : `per ${p.length} ${p.lengthUnit}s`;

/**
 * Where the mandate ends: the time the owner asked for when the file is the one installed, else
 * an estimate, and always the position the chain holds.
 */
const endWords = (m: OnChainMandate, localHash?: string, fileEnd?: string) => {
  const end = m.validUntil;
  if (end === null) return "no end";
  const time =
    fileEnd !== undefined && m.mandateHash === localHash
      ? `${fileEnd} as in the file, `
      : end.approxTime
        ? `${approx(end.approxTime)}, `
        : "";
  return `${time}${end.unit} ${end.position}`;
};

/**
 * A mandate as the chain holds it. `localHash` is the hash of the file it is compared with, and
 * `fileEnd` that file's `validUntil`: when the hashes match, it is the end the owner asked for.
 */
export const describeOnChain = (
  m: OnChainMandate,
  at: ChainPosition,
  localHash?: string,
  fileEnd?: string,
) => {
  const amount = (v: bigint) => `${fromBaseUnits(v, m.decimals)} ${m.asset.symbol}`;
  const hash =
    localHash === undefined
      ? m.mandateHash
      : m.mandateHash === localHash
        ? `${m.mandateHash} (matches the file)`
        : `${m.mandateHash} (does NOT match the file, whose hash is ${localHash})`;
  // A payment made now runs in the next position, as `check` assumes.
  const next = at.position + 1;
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
        ? `at most ${amount(m.period.limit)} ${window(m.period)}, ` +
          `${amount(periodWindow(m.period, next).spent)} spent in the current window`
        : "no cap",
    ],
    ["Payees", m.payees],
    [
      "Valid until",
      `${endWords(m, localHash, fileEnd)}${isExpiredAt(m, next) ? " (expired)" : ""}`,
    ],
  ]);
};

/** The end of a mandate in words: its approximate time, or its position when there is none. */
const ends = (m: OnChainMandate) => {
  const end = m.validUntil;
  if (end === null) return "no end";
  return end.approxTime ? approx(end.approxTime) : `${end.unit} ${end.position}`;
};

/** `active`, or why the agent can no longer pay with it or pays without a period cap. */
const stateAt = (m: OnChainMandate, position: number) =>
  [
    ...(isExpiredAt(m, position) ? ["expired"] : []),
    ...(m.installState === "incomplete" ? ["incomplete"] : []),
  ].join(", ") || "active";

/** A public key shortened for a column. `show` prints it whole. */
const short = (key: string) => (key.length > 12 ? `${key.slice(0, 5)}…${key.slice(-4)}` : key);

/** Mandates as the chain holds them, one line each, as of a payment made now. */
export const listOnChain = (mandates: readonly OnChainMandate[], at: ChainPosition) => {
  const next = at.position + 1;
  const rows = [
    ["Rule", "State", "Asset", "Ends", "Agent", "Hash"],
    ...mandates.map((m) => [
      m.ruleRef,
      stateAt(m, next),
      m.asset.symbol,
      ends(m),
      m.agents.map(short).join(", ") || "none",
      m.mandateHash.slice(0, 16),
    ]),
  ];
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => r[i]?.length ?? 0))) ?? [];
  return rows
    .map((r) => `  ${r.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  ")}`.trimEnd())
    .join("\n");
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
