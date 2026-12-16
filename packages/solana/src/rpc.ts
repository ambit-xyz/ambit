import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  isSolanaError,
  type RpcTransport,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
} from "@solana/kit";
import type { SolanaRpc } from "./context.js";

const TOO_MANY_REQUESTS = 429;
const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const isRateLimited = (error: unknown): boolean =>
  isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) &&
  error.context.statusCode === TOO_MANY_REQUESTS;

/**
 * Sends a request again when the node answers 429, which public RPC nodes do under light load.
 * A rate-limited request was not run, so sending it again cannot run it twice.
 */
export const retryWhenRateLimited =
  (transport: RpcTransport, delaysMs: readonly number[] = RETRY_DELAYS_MS): RpcTransport =>
  async (request) => {
    for (const delay of delaysMs) {
      try {
        return await transport(request);
      } catch (error) {
        if (!isRateLimited(error)) throw error;
        await sleep(delay);
      }
    }
    return transport(request);
  };

export const createRpc = (url: string): SolanaRpc =>
  createSolanaRpcFromTransport(retryWhenRateLimited(createDefaultRpcTransport({ url })));
