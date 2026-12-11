import { execFile } from "node:child_process";
import { createInterface } from "node:readline/promises";
import type { ChainModule } from "@ambit/core";
import { stellarChain } from "@ambit/stellar";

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
  // From dist/ or src/ of this package to the repo's config.
  defaultConfig: new URL("../../../config/networks.json", import.meta.url),
});
