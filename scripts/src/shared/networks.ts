import { readFileSync, writeFileSync } from "node:fs";
import { type ChainId, networkEntry, parseChainId } from "@ambit-xyz/core";

export const CONFIG_URL = new URL("../../../config/networks.json", import.meta.url);

/** One network's raw entry of config/networks.json. Throws for an ID the file does not list. */
export const readNetworkEntry = (chain: ChainId): Record<string, unknown> => {
  parseChainId(chain);
  return networkEntry(JSON.parse(readFileSync(CONFIG_URL, "utf8")), chain);
};

/**
 * Sets string fields in one network's block of config/networks.json, keeping the file's layout.
 * A field must already be there, as `null` or a string, and its name must not repeat in the block.
 */
export const writeNetworkFields = (chain: ChainId, fields: Record<string, string>): void => {
  let text = readFileSync(CONFIG_URL, "utf8");
  for (const [field, value] of Object.entries(fields)) {
    const start = text.indexOf(`"${chain}": {`);
    const match = new RegExp(`("${field}":\\s*)(null|"[^"]*")`).exec(text.slice(start));
    if (start < 0 || !match) throw new Error(`${chain}.${field} not found in networks.json`);
    const at = start + match.index;
    text = `${text.slice(0, at)}${match[1]}"${value}"${text.slice(at + match[0].length)}`;
  }
  writeFileSync(CONFIG_URL, text);
};
