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

/** The reverse of `toBaseUnits`, without trailing zeros: 205000000n with 7 decimals is "20.5". */
export const fromBaseUnits = (units: bigint, decimals: number): string => {
  const sign = units < 0n ? "-" : "";
  const abs = units < 0n ? -units : units;
  const base = 10n ** BigInt(decimals);
  const fraction = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${sign}${abs / base}${fraction ? `.${fraction}` : ""}`;
};
