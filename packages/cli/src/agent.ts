import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { chainModuleFor } from "@ambit-xyz/core";
import { CliError, type Deps } from "./io.js";

export type KeygenOptions = { network: string; out: string };

/**
 * A new key for an agent, made by the chain package of `network`. The secret goes to `out`, which
 * must not exist yet, and is never printed. The public key is printed as the signer the mandate
 * names. Ambit keeps no copy: the agent holds the key.
 */
export const agentKeygen = async (opts: KeygenOptions, deps: Deps) => {
  let module: ReturnType<typeof chainModuleFor>;
  try {
    module = chainModuleFor(deps.modules, opts.network);
  } catch (e) {
    throw new CliError((e as Error).message);
  }
  const { signer, secret } = module.generateAgentKey();
  await mkdir(dirname(opts.out), { recursive: true, mode: 0o700 });
  try {
    // `wx`: never over an existing file, which may hold a key in use.
    await writeFile(opts.out, `${secret}\n`, { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new CliError(`${opts.out} already exists: choose another --out`);
    }
    throw e;
  }
  const private_ = process.platform === "win32" ? "" : ", which only your user can read";
  deps.out(`New agent key for ${opts.network}: ${signer.publicKey}`);
  deps.out(`The secret is in ${opts.out}${private_}. Give it to the agent: Ambit keeps no copy.`);
  deps.out("");
  deps.out("The mandate names the agent with this signer:");
  deps.out(`  "signer": ${JSON.stringify(signer)}`);
};
