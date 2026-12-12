import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { ChainModule } from "@ambit-xyz/core";
import { stellarChain } from "@ambit-xyz/stellar";

/** Everything a command touches besides its arguments and files. Tests replace it. */
export type Deps = {
  /** One per chain package. A new chain adds one entry. */
  modules: readonly ChainModule[];
  /** Reads a named identity's secret from a chain's own key store, by CAIP-2 namespace. */
  identities: Record<string, (name: string) => Promise<string>>;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Whether someone can answer a question on this terminal. */
  interactive: boolean;
  ask: (question: string) => Promise<string>;
  /** Used when `--config` is not given. */
  defaultConfig: URL;
  /** Printed by `--version`. */
  version?: string;
};

/** A message for the user, with optional detail lines. Printed without a stack trace. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
    this.name = "CliError";
  }
}

/** Reads a named identity's secret with the chain's own key store command. */
const keyStoreReader =
  ({ command, args }: NonNullable<ChainModule["keyStore"]>) =>
  (name: string) =>
    new Promise<string>((resolve, reject) => {
      execFile(command, args(name), { encoding: "utf8" }, (error, stdout, stderr) => {
        if (!error) return resolve(stdout.trim());
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        reject(
          new CliError(
            missing
              ? `the ${command} CLI is not installed: install it, or pass --owner-file`
              : `${[command, ...args(name)].join(" ")} failed: ${stderr.trim() || "no output"}`,
          ),
        );
      });
    });

/**
 * The network config used when `--config` is not given. An installed package carries a copy of
 * the repository's `config/networks.json`, written when it is packed. Run from the repository,
 * there is no copy and the repository's own file is read.
 */
const defaultConfig = (): URL => {
  const packaged = new URL("../networks.json", import.meta.url);
  return existsSync(fileURLToPath(packaged))
    ? packaged
    : new URL("../../../config/networks.json", import.meta.url);
};

/** The chain packages this CLI is built with. A new chain adds one entry. */
const MODULES: readonly ChainModule[] = [stellarChain];

export const nodeDeps = (): Deps => ({
  modules: MODULES,
  identities: Object.fromEntries(
    MODULES.flatMap((m) => (m.keyStore ? [[m.namespace, keyStoreReader(m.keyStore)]] : [])),
  ),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask: async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(question);
    } finally {
      rl.close();
    }
  },
  defaultConfig: defaultConfig(),
  version: (
    JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    }
  ).version,
});
