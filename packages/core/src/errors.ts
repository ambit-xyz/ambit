// Errors a chain adapter throws when it reads something it cannot vouch for. They live here, not in
// a chain package, so the SDK and the CLI can recognise them without importing one.

/** The account does not run the account code the network config supports. */
export class UnsupportedAccount extends Error {
  constructor(
    readonly account: string,
    readonly detail: string,
  ) {
    super(`${account} does not run the supported account code: ${detail}`);
    this.name = "UnsupportedAccount";
  }
}

/**
 * A mandate rule is on an asset the network does not list. Without the asset's decimals its
 * amounts cannot be read, so the rule is not read at all.
 */
export class UnsupportedAsset extends Error {
  constructor(
    readonly account: string,
    readonly ruleRef: string,
    readonly contract: string,
  ) {
    super(`rule ${ruleRef} of ${account} is on ${contract}, which the network does not list`);
    this.name = "UnsupportedAsset";
  }
}

/**
 * An install did not complete. `ruleRef` names a rule the install created, if any. `rolledBack`
 * says whether that rule was removed again: if not, the chain holds a partial mandate.
 */
export class MandateInstallError extends Error {
  constructor(
    message: string,
    readonly ruleRef: string | null,
    readonly rolledBack: boolean,
  ) {
    super(message);
    this.name = "MandateInstallError";
  }
}
