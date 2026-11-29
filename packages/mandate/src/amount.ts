// Amounts are decimal strings. On-chain they are integers in the asset's base unit, for example
// stroops on Stellar (1 USDC = 10^7). The number of decimals comes from the chain profile.

/** Any number of decimals, no sign, no exponent, no leading zeros ("0.5" is fine, "00.5" is not). */
export const AMOUNT_PATTERN = "^(0|[1-9][0-9]*)(\\.[0-9]+)?$";

const AMOUNT_REGEX = new RegExp(AMOUNT_PATTERN);

/** Number of digits after the decimal point. */
export const decimalsOf = (amount: string): number => amount.split(".")[1]?.length ?? 0;

/**
 * Converts a decimal amount to base units: `toBaseUnits("12.5", 7)` is `125000000n`. Exact, no
 * floating point. Throws on an invalid amount or more decimals than `decimals`.
 */
export const toBaseUnits = (amount: string, decimals: number): bigint => {
  if (!AMOUNT_REGEX.test(amount)) throw new Error(`invalid amount: ${amount}`);
  if (decimalsOf(amount) > decimals) {
    throw new Error(`more than ${decimals} decimals: ${amount}`);
  }
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
};
