import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import { decimalsOf, toBaseUnits } from "./amount.js";
import { type ChainProfile, profileCovers, splitChainId } from "./chains/profile.js";
import { type MandateError, mandateError } from "./errors.js";
import { mandateSchema } from "./schema.js";
import type { AssetInfo, ChainId, Mandate } from "./types.js";

export const MAX_PAYEES = 20;
export const MAX_VALID_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the validator needs from outside. Passed in so the package has no network or file code. */
export type ValidationContext = {
  network: ChainId;
  assets: readonly AssetInfo[];
  now: Date;
  /** The formats of the network's chain, from its chain package. */
  profile: ChainProfile;
};

export type ValidationResult =
  | { ok: true; mandate: Mandate }
  | { ok: false; errors: MandateError[] };

const ajv = new Ajv2020({ allErrors: true, strict: true });
const checkSchema = ajv.compile<Mandate>(mandateSchema);

/** "/limits/maxPerPayment" → "limits.maxPerPayment" */
const dotted = (pointer: string) => pointer.split("/").filter(Boolean).join(".");
const join = (parent: string, child: string) => (parent ? `${parent}.${child}` : child);

const fromAjv = (e: ErrorObject): MandateError => {
  const parent = dotted(e.instancePath);
  if (e.keyword === "required") {
    return mandateError("schema", join(parent, String(e.params.missingProperty)));
  }
  if (e.keyword === "additionalProperties") {
    return mandateError("unknownField", join(parent, String(e.params.additionalProperty)));
  }
  return mandateError("schema", parent);
};

const checkAddresses = (m: Mandate, profile: ChainProfile): MandateError[] => {
  const errors: MandateError[] = [];
  if (!profile.isAccount(m.account)) errors.push(mandateError("invalidAddress", "account"));
  if (!profile.isSigner(m.agent.signer.type, m.agent.signer.publicKey)) {
    errors.push(mandateError("invalidAddress", "agent.signer.publicKey"));
  }
  if (!profile.isAsset(m.asset.contract)) {
    errors.push(mandateError("invalidAddress", "asset.contract"));
  }
  m.payees.forEach((payee, i) => {
    if (!profile.isPayee(payee)) errors.push(mandateError("invalidAddress", `payees.${i}`));
  });
  return errors;
};

const isPilotNetwork = (m: Mandate, profile: ChainProfile) =>
  profile.pilotNetworks.includes(splitChainId(m.network)?.reference ?? "");

const checkAsset = (
  m: Mandate,
  asset: AssetInfo | undefined,
  profile: ChainProfile,
): MandateError[] => {
  // An asset with no pilot cap is not allowed on a pilot network, so none is used there uncapped.
  if (!asset || (isPilotNetwork(m, profile) && asset.pilotCap === undefined)) {
    return [mandateError("assetNotSupported", "asset.symbol")];
  }
  if (m.asset.contract !== asset.contract) {
    return [mandateError("assetContractMismatch", "asset.contract")];
  }
  return [];
};

const checkLimits = (m: Mandate, asset: AssetInfo, profile: ChainProfile): MandateError[] => {
  const { decimals } = asset;
  const { maxBaseUnits } = profile;
  const tooPrecise = (["maxPerPayment", "maxPerPeriod"] as const)
    .filter((field) => decimalsOf(m.limits[field]) > decimals)
    .map((field) => mandateError("schema", `limits.${field}`));
  if (tooPrecise.length > 0) return tooPrecise;

  const perPayment = toBaseUnits(m.limits.maxPerPayment, decimals);
  const perPeriod = toBaseUnits(m.limits.maxPerPeriod, decimals);
  const errors: MandateError[] = [];
  if (perPayment <= 0n) errors.push(mandateError("amountNotPositive", "limits.maxPerPayment"));
  if (perPeriod <= 0n) errors.push(mandateError("amountNotPositive", "limits.maxPerPeriod"));
  if (perPayment > maxBaseUnits) {
    errors.push(mandateError("amountTooLarge", "limits.maxPerPayment"));
  }
  if (perPeriod > maxBaseUnits) errors.push(mandateError("amountTooLarge", "limits.maxPerPeriod"));
  if (perPayment > perPeriod) errors.push(mandateError("perPaymentAbovePeriod", "limits"));
  const cap = asset.pilotCap;
  if (cap !== undefined && isPilotNetwork(m, profile) && perPeriod > toBaseUnits(cap, decimals)) {
    errors.push(mandateError("pilotCap", "limits.maxPerPeriod", { cap, asset: asset.symbol }));
  }
  return errors;
};

const checkPayees = (m: Mandate): MandateError[] => {
  const errors: MandateError[] = [];
  if (m.payees.length > MAX_PAYEES) errors.push(mandateError("tooManyPayees", "payees"));
  if (m.payees.includes(m.account)) errors.push(mandateError("payeeIsAccount", "payees"));
  return errors;
};

const checkDates = (m: Mandate, ctx: ValidationContext): MandateError[] => {
  const now = ctx.now.getTime();
  const until = Date.parse(m.validUntil);
  const from = m.validFrom === undefined ? null : Date.parse(m.validFrom);
  // The pattern accepts shapes like month 13. Date.parse rejects them.
  if (Number.isNaN(until)) return [mandateError("schema", "validUntil")];
  if (from !== null && Number.isNaN(from)) return [mandateError("schema", "validFrom")];
  // A start after the end is the mistake to report, even when the end has passed too.
  if (from !== null && until <= from) return [mandateError("endBeforeStart", "validUntil")];
  if (until <= now) return [mandateError("expired", "validUntil")];
  if (until > now + MAX_VALID_DAYS * DAY_MS) return [mandateError("tooFar", "validUntil")];
  return [];
};

/**
 * Validates a parsed mandate. Shape first (JSON Schema), then that `ctx.profile` serves `network`.
 * If either fails, stop there: the other checks need the right types and the chain's formats.
 * Otherwise run every check and return all errors.
 */
export const validateMandate = (input: unknown, ctx: ValidationContext): ValidationResult => {
  if (!checkSchema(input)) {
    return { ok: false, errors: (checkSchema.errors ?? []).map(fromAjv) };
  }
  const m = input;
  const { profile } = ctx;
  if (!profileCovers(profile, m.network)) {
    return { ok: false, errors: [mandateError("chainNotSupported", "network")] };
  }
  const asset = ctx.assets.find((a) => a.symbol === m.asset.symbol);
  const errors = [
    ...(m.network === ctx.network ? [] : [mandateError("networkMismatch", "network")]),
    ...checkAddresses(m, profile),
    ...checkAsset(m, asset, profile),
    // Amounts are in the asset's base unit, so they cannot be checked without a known asset.
    ...(asset ? checkLimits(m, asset, profile) : []),
    ...checkPayees(m),
    ...checkDates(m, ctx),
  ];
  return errors.length === 0 ? { ok: true, mandate: m } : { ok: false, errors };
};
