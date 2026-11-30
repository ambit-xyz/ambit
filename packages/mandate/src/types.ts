export type ChainId = string;

export type AssetInfo = {
  code: string;
  contract: string;
  decimals: number;
  /**
   * An asset with no `pilotCap` cannot be used on a pilot
   * network at all.
   */
  pilotCap?: string;
};
export type Period = "1h" | "1d" | "7d" | "30d";

export type Mandate = {
  version: "ambit-mandate/0";
  id: string;
  network: ChainId;
  account: string;
  agent: {
    label: string;
    signer: { type: "ed25519"; publicKey: string };
  };
  asset: { code: string; contract: string };
  limits: {
    maxPerPayment: string;
    maxPerPeriod: string;
    period: Period;
  };
  payees: string[];
  validFrom?: string;
  validUntil: string;
  description: string;
};
