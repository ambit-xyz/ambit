import { explainCheck, preCheck, type Remaining } from "@ambit/core";
import { fromBaseUnits, toBaseUnits } from "@ambit/mandate";
import { CliError, type Deps } from "./io.js";
import { lookup, type NetworkOptions, type RuleOptions } from "./mandate.js";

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
  const { chain, at, account, ruleRef, mandate, localHash } = await lookup(file, opts, deps);
  let amount = 0n;
  if (mandate) {
    try {
      amount = toBaseUnits(opts.amount, mandate.decimals);
    } catch {
      throw new CliError(
        `not an amount of ${mandate.asset.symbol} (at most ${mandate.decimals} decimals): ${opts.amount}`,
      );
    }
  }
  const payment = {
    network: chain.network,
    asset: opts.asset ?? mandate?.asset.contract ?? "",
    to: opts.to,
    amount,
  };
  // The payment runs in a later ledger than the last closed one.
  const position = at.position + 1;
  const result = preCheck({
    mandate,
    payment,
    position,
    ...(localHash === undefined ? {} : { localHash }),
  });

  const units = (v: bigint) =>
    mandate ? `${fromBaseUnits(v, mandate.decimals)} ${mandate.asset.symbol}` : "nothing";
  deps.out(
    `  Rule          ${ruleRef === null ? "none" : `${ruleRef} on ${account}`} (${chain.network})`,
  );
  deps.out(`  Result        ${result.ok ? "allowed" : `refused: ${result.reason}`}`);
  deps.out(`                ${explainCheck(result, mandate, payment)}`);
  deps.out(
    `  Remaining     ${describeRemaining(result.remaining, units, mandate?.period?.lengthUnit)}`,
  );
  if (!result.ok) throw new RefusedPayment();
};

const describeRemaining = (r: Remaining, units: (v: bigint) => string, unit = "position") =>
  [
    `at most ${units(r.perPayment)} per payment`,
    r.period === null ? "no period cap" : `${units(r.period)} left in this period`,
    ...(r.periodResetsAtLedger === null
      ? []
      : [`more frees up at ${unit} ${r.periodResetsAtLedger}`]),
  ].join(", ");

/** A refused payment: the answer has been printed, the exit code says it. */
export class RefusedPayment extends Error {
  constructor() {
    super("refused");
    this.name = "RefusedPayment";
  }
}
