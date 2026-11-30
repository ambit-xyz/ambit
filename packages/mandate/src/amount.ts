// Amounts are decimal strings. On-chain they are integers in the asset's base unit, for example
// stroops on Stellar (1 unit = 10^7 stroops). The number of decimals comes from the asset.

export const AMOUNT_PATTERN = "^(0|[1-9][0-9]*)(\\.[0-9]+)?$";

const AMOUNT_REGEX = new RegExp(AMOUNT_PATTERN);

export const decimalsOf = (amount: string): number => amount.split(".")[1]?.length ?? 0;

export const toBaseUnits = (amount: string, decimals: number): bigint => {
  if (!AMOUNT_REGEX.test(amount)) throw new Error(`invalid amount: ${amount}`);
  if (decimalsOf(amount) > decimals) {
    throw new Error(`more than ${decimals} decimals: ${amount}`);
  }
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
};
