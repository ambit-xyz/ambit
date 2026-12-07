import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";

export const sym = (s: string): xdr.ScVal => xdr.ScVal.scvSymbol(s);

export const addr = (address: string): xdr.ScVal => new Address(address).toScVal();
export const u32 = (n: number): xdr.ScVal => xdr.ScVal.scvU32(n);
export const i128 = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" });
export const native = (value: xdr.ScVal): unknown => scValToNative(value);

/** Lowercase hex without relying on Node's `Buffer`. */
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** A `#[contracttype]` struct: an ScMap with symbol keys, sorted as Soroban requires. */
export const struct = (fields: Record<string, xdr.ScVal>): xdr.ScVal =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] as xdr.ScVal })),
  );
