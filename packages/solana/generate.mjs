// Writes src/generated/ from the program's IDL. Run it after `anchor build` changed the IDL:
//
//   cp ../../contracts/solana/target/idl/ambit_account.json idl/
//   pnpm --filter @ambit-xyz/solana generate
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { createFromRoot } from "codama";

const idl = JSON.parse(readFileSync(new URL("idl/ambit_account.json", import.meta.url), "utf8"));
const output = fileURLToPath(new URL(".", import.meta.url));

await createFromRoot(rootNodeFromAnchor(idl)).accept(
  renderVisitor(output, { importExtension: "js", syncPackageJson: false }),
);
