import {
  type RpcTransport,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  SolanaError,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { retryWhenRateLimited } from "../src/rpc.js";

const httpError = (statusCode: number) =>
  new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
    statusCode,
    message: "refused",
    headers: new Headers(),
  });

const transportFailing = (...statuses: number[]) => {
  let calls = 0;
  const transport = (async () => {
    const status = statuses[calls];
    calls += 1;
    if (status !== undefined) throw httpError(status);
    return "answer";
  }) as RpcTransport;
  return { transport, calls: () => calls };
};

const request = { payload: {} };

describe("retryWhenRateLimited", () => {
  it("sends again after a 429 until the node answers", async () => {
    const { transport, calls } = transportFailing(429, 429);
    expect(await retryWhenRateLimited(transport, [0, 0])(request)).toBe("answer");
    expect(calls()).toBe(3);
  });

  it("gives up after its last delay", async () => {
    const { transport, calls } = transportFailing(429, 429, 429);
    await expect(retryWhenRateLimited(transport, [0, 0])(request)).rejects.toThrow();
    expect(calls()).toBe(3);
  });

  it("does not send again after any other error", async () => {
    const { transport, calls } = transportFailing(500);
    await expect(retryWhenRateLimited(transport, [0, 0])(request)).rejects.toThrow();
    expect(calls()).toBe(1);
  });
});
