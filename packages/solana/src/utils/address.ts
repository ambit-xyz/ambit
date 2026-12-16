import {
  type Address,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU32Encoder,
} from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { findSmartAccountPda, findVaultPda } from "../generated/index.js";

const RULE_SEED = new TextEncoder().encode("rule");

export const ACCOUNT_ID_SIZE = 32;

/** The owner's Default rule, created with the account. */
export const OWNER_RULE_ID = 0;

export const accountAddress = async (
  programAddress: Address,
  accountId: Uint8Array,
): Promise<Address> => (await findSmartAccountPda({ accountId }, { programAddress }))[0];

export const vaultAddress = async (programAddress: Address, account: Address): Promise<Address> =>
  (await findVaultPda({ smartAccount: account }, { programAddress }))[0];

/** The IDL only derives the owner rule's address, so the seeds of any rule are spelled out here. */
export const ruleAddress = async (
  programAddress: Address,
  account: Address,
  ruleId: number,
): Promise<Address> => {
  const seeds = [RULE_SEED, getAddressEncoder().encode(account), getU32Encoder().encode(ruleId)];
  return (await getProgramDerivedAddress({ programAddress, seeds }))[0];
};

export const tokenAccountAddress = async (mint: Address, owner: Address): Promise<Address> =>
  (await findAssociatedTokenPda({ mint, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
