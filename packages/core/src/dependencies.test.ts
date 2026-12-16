// Keeps the package layout honest: which package may depend on which, and which code must run in
// the browser. apps/ and scripts/ are not checked: they may use chain libraries.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const PACKAGES = new URL("../../", import.meta.url);

const directories = readdirSync(PACKAGES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const packages = directories.map((dir) => {
  const pkg = JSON.parse(readFileSync(new URL(`${dir}/package.json`, PACKAGES), "utf8")) as {
    name: string;
    dependencies?: Record<string, string>;
  };
  return { dir, name: pkg.name, deps: Object.keys(pkg.dependencies ?? {}) };
});
const depsOf = (name: string) => packages.find((p) => p.name === name)?.deps ?? [];
const ambit = (deps: string[]) => deps.filter((d) => d.startsWith("@ambit-xyz/"));

/** Non-test `.ts` files under a package's `src`, recursively. */
const sources = (dir: string): string[] =>
  readdirSync(new URL(`${dir}/src/`, PACKAGES), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => `${dir}/src/${f}`);

describe("package dependencies", () => {
  it("finds the packages", () => {
    expect(packages.map((p) => p.name)).toEqual(
      expect.arrayContaining(["@ambit-xyz/mandate", "@ambit-xyz/core"]),
    );
  });

  it.each(packages.filter((p) => p.name !== "@ambit-xyz/stellar"))(
    "$name has no Stellar library: only @ambit-xyz/stellar may",
    ({ deps }) => {
      expect(deps.filter((d) => d.startsWith("@stellar/"))).toEqual([]);
    },
  );

  it.each(packages.filter((p) => p.name !== "@ambit-xyz/solana"))(
    "$name has no Solana library: only @ambit-xyz/solana may",
    ({ deps }) => {
      expect(deps.filter((d) => /^@solana(-program)?\//.test(d))).toEqual([]);
    },
  );

  it("solana depends on no Ambit package but mandate", () => {
    expect(ambit(depsOf("@ambit-xyz/solana"))).toEqual(["@ambit-xyz/mandate"]);
  });

  it("mandate depends on no Ambit package", () => {
    expect(ambit(depsOf("@ambit-xyz/mandate"))).toEqual([]);
  });

  it("core depends on no Ambit package but mandate", () => {
    expect(ambit(depsOf("@ambit-xyz/core")).filter((d) => d !== "@ambit-xyz/mandate")).toEqual([]);
  });

  it.each(["@ambit-xyz/sdk", "@ambit-xyz/evidence"])(
    "%s does not depend on a chain package",
    (name) => {
      expect(depsOf(name)).not.toContain("@ambit-xyz/stellar");
    },
  );

  // The low-level entry exposes Stellar SDK types. Other packages use the plain main entry.
  it.each(packages.filter((p) => p.name !== "@ambit-xyz/stellar").flatMap((p) => sources(p.dir)))(
    "%s does not import @ambit-xyz/stellar/low-level",
    (file) => {
      expect(readFileSync(new URL(file, PACKAGES), "utf8")).not.toContain(
        "@ambit-xyz/stellar/low-level",
      );
    },
  );
});

describe("browser code", () => {
  // These packages also run in the dashboard, so they must not use Node built-ins.
  it.each(["mandate", "core", "stellar", "solana"].flatMap(sources))(
    "%s imports no Node built-in",
    (file) => {
      const text = readFileSync(new URL(file, PACKAGES), "utf8");
      expect(text).not.toMatch(/from\s+["']node:|require\(\s*["']node:/);
    },
  );
});
