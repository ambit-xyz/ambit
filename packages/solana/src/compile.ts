import {
  type AssetInfo,
  type ChainId,
  type MandateError,
  mandateHashBytes,
  type Period,
  toBaseUnits,
  validateMandate,
} from "@ambit-xyz/mandate";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { type AccountMeta, type Address, address, createNoopSigner } from "@solana/kit";
import {
  type AddContextRuleInstructionDataArgs,
  getAddContextRuleInstruction,
  policyConfig,
  ruleContext,
  ruleSigner,
} from "./generated/index.js";
import { solanaProfile } from "./profile.js";
import { OWNER_RULE_ID, ruleAddress } from "./utils/address.js";

export const PERIOD_SECONDS: Record<Period, number> = {
  "1h": 3_600,
  "1d": 86_400,
  "7d": 604_800,
  "30d": 2_592_000,
};

const RULE_NAME_SIZE = 32;

/**
 * What the compiler needs from outside. `ruleId` is the account's `nextRuleId` and `now` the
 * cluster's time, read together, so the same context always gives the same instruction.
 */
export type CompileContext = {
  network: ChainId;
  assets: readonly AssetInfo[];
  now: Date;
  programId: string;
  ruleId: number;
  /** An ed25519 signer of the account's Default rule: it signs the transaction. */
  owner: string;
  /** Pays the fee and the new rule's rent. The owner, unless given. */
  payer?: string;
};

export type RuleArgs = Omit<AddContextRuleInstructionDataArgs, "assertion">;

export type PlainInstruction = {
  programAddress: Address;
  accounts: AccountMeta[];
  data: Uint8Array;
};

export type CompiledMandate = {
  network: ChainId;
  account: string;
  ruleId: number;
  rule: string;
  /** 64 hex characters. */
  mandateHash: string;
  args: RuleArgs;
  instruction: PlainInstruction;
};

export type CompileResult =
  | { ok: true; compiled: CompiledMandate }
  | { ok: false; errors: MandateError[] };

const ruleName = (id: string): Uint8Array => {
  const name = new Uint8Array(RULE_NAME_SIZE);
  name.set(utf8ToBytes(id));
  return name;
};

/**
 * Turns a mandate into the `add_context_rule` instruction that installs it. Validates first and
 * compiles only a valid mandate. It reads no network and no clock.
 */
export const compile = async (input: unknown, ctx: CompileContext): Promise<CompileResult> => {
  const validated = validateMandate(input, {
    network: ctx.network,
    assets: ctx.assets,
    now: ctx.now,
    profile: solanaProfile,
  });
  if (!validated.ok) return validated;

  const { mandate } = validated;
  const asset = ctx.assets.find((a) => a.symbol === mandate.asset.symbol) as AssetInfo;
  const hash = mandateHashBytes(mandate);
  const programAddress = address(ctx.programId);
  const account = address(mandate.account);
  const owner = address(ctx.owner);
  const rule = await ruleAddress(programAddress, account, ctx.ruleId);

  const args: RuleArgs = {
    context: ruleContext("Token", { mint: address(mandate.asset.contract) }),
    name: ruleName(mandate.id),
    validUntil: BigInt(Math.floor(Date.parse(mandate.validUntil) / 1000)),
    signers: [ruleSigner("Ed25519", [address(mandate.agent.signer.publicKey)])],
    policies: [
      policyConfig("Payees", [
        {
          mandateHash: hash,
          maxPerPayment: toBaseUnits(mandate.limits.maxPerPayment, asset.decimals),
          payees: mandate.payees.map((payee) => address(payee)),
        },
      ]),
      policyConfig("SpendingLimit", [
        {
          limit: toBaseUnits(mandate.limits.maxPerPeriod, asset.decimals),
          periodSeconds: PERIOD_SECONDS[mandate.limits.period],
        },
      ]),
    ],
  };

  const instruction = getAddContextRuleInstruction(
    {
      payer: createNoopSigner(ctx.payer === undefined ? owner : address(ctx.payer)),
      authority: createNoopSigner(owner),
      smartAccount: account,
      ownerRule: await ruleAddress(programAddress, account, OWNER_RULE_ID),
      rule,
      ...args,
      assertion: null,
    },
    { programAddress },
  );

  return {
    ok: true,
    compiled: {
      network: mandate.network,
      account: mandate.account,
      ruleId: ctx.ruleId,
      rule,
      mandateHash: bytesToHex(hash),
      args,
      instruction: {
        programAddress: instruction.programAddress,
        accounts: instruction.accounts.map(({ address, role }) => ({ address, role })),
        data: new Uint8Array(instruction.data),
      },
    },
  };
};
