import type { AssetInfo, ChainId } from "@ambit-xyz/mandate";
import type {
  Address,
  GetBlockHeightApi,
  GetLatestBlockhashApi,
  GetMultipleAccountsApi,
  GetSignatureStatusesApi,
  Rpc,
  SendTransactionApi,
  SimulateTransactionApi,
} from "@solana/kit";

export type SolanaRpc = Rpc<
  GetMultipleAccountsApi &
    GetLatestBlockhashApi &
    SimulateTransactionApi &
    SendTransactionApi &
    GetSignatureStatusesApi &
    GetBlockHeightApi
>;

export type ClientContext = {
  network: ChainId;
  programAddress: Address;
  /** The program's `AMBIT_SIGNER` on the network, or null when the config does not name it. */
  ambitSigner: Address | null;
  assets: readonly AssetInfo[];
  rpc: SolanaRpc;
  pollIntervalMs: number;
};

export const COMMITMENT = "confirmed";
