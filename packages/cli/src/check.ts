import { checkOnChain, type Remaining } from "@ambit-xyz/core";
import { fromBaseUnits } from "@ambit-xyz/mandate";
import { CliError, type Deps } from "./io.js";
import { type NetworkOptions, queryOf, type RuleOptions, readingOne } from "./mandate.js";

export type CheckOptions = NetworkOptions &
  RuleOptions & {
    to: string;
    amount: string;
    /** Another asset contract than the mandate's, to see how such a request is answered. */
    asset?: string;
  };

/**
 * Would the agent's payment pass? Reads the mandate's rule and answers as the chain would, with
 * what is left. Signs and sends nothing. Exits 1 when the payment would be refused.
 */
export const checkPayment = async (file: string | undefined, opts: CheckOptions, deps: Deps) => {
  const { chain, query } = await queryOf(file, opts, deps);
  const checked = await readingOne(
    checkOnChain(chain.adapter, query, {
      to: opts.to,
      amount: opts.amount,
      ...(opts.asset === undefined ? {} : { asset: opts.asset }),
    }),
    chain.network,
    file,
  );
  const { mandate, ruleRef, account } = checked.found;
  if (!checked.ok) {
    throw new CliError(
      `not an amount of ${mandate?.asset.symbol} (at most ${mandate?.decimals} decimals): ${opts.amount}`,
    );
  }
  const { result, explanation } = checked;

  const units = (v: bigint) =>
    mandate ? `${fromBaseUnits(v, mandate.decimals)} ${mandate.asset.symbol}` : "nothing";
  deps.out(
    `  Rule          ${ruleRef === null ? "none" : `${ruleRef} on ${account}`} (${chain.network})`,
  );
  deps.out(`  Result        ${result.ok ? "allowed" : `refused: ${result.reason}`}`);
  deps.out(`                ${explanation}`);
  deps.out(
    `  Remaining     ${
      mandate
        ? describeRemaining(result.remaining, units, mandate.period?.lengthUnit)
        : "none: there is no mandate rule to pay with"
    }`,
  );
  if (!result.ok) throw new RefusedPayment();
};

const describeRemaining = (r: Remaining, units: (v: bigint) => string, unit = "position") =>
  [
    `at most ${units(r.perPayment)} per payment`,
    r.period === null ? "no period cap" : `${units(r.period)} left in this period`,
    ...(r.periodResetsAt === null ? [] : [`more frees up at ${unit} ${r.periodResetsAt}`]),
  ].join(", ");

/** A refused payment: the answer has been printed, the exit code says it. */
export class RefusedPayment extends Error {
  constructor() {
    super("refused");
    this.name = "RefusedPayment";
  }
}
