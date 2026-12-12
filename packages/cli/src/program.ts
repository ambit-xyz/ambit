import { Command, CommanderError, Option } from "commander";
import { accountCreate } from "./account.js";
import { agentKeygen } from "./agent.js";
import { checkPayment, RefusedPayment } from "./check.js";
import { CliError, type Deps } from "./io.js";
import {
  createMandate,
  exportMandate,
  listMandates,
  pruneMandates,
  revokeMandate,
  showMandate,
} from "./mandate.js";

const network = (cmd: Command) =>
  cmd
    .option("--network <id>", "CAIP-2 network ID, such as stellar:testnet (default: the mandate's)")
    .option(
      "--config <path>",
      "network config file (default: the networks.json this CLI was released with, not one in the current folder)",
    )
    .option("--rpc-url <url>", "RPC endpoint to use instead of the config's");

const rule = (cmd: Command) =>
  cmd
    .option("--account <address>", "the account, when no mandate file is given")
    .option("--rule <id>", "the rule, when no mandate file is given");

const signing = (cmd: Command) =>
  cmd
    .addOption(
      new Option(
        "--owner <name>",
        "owner identity in the chain's key store (on Stellar: stellar keys)",
      ).conflicts("ownerFile"),
    )
    .option("--owner-file <path>", "file holding the owner's secret key")
    .option("-y, --yes", "sign without asking");

/** Runs the CLI on `argv` (without the program name) and returns the exit code. */
export const run = async (argv: string[], deps: Deps): Promise<number> => {
  const program = new Command("ambit")
    .description("Spending mandates for AI agents.")
    .exitOverride()
    .configureOutput({
      writeOut: (text) => deps.out(text.replace(/\n$/, "")),
      writeErr: (text) => deps.err(text.replace(/\n$/, "")),
    });
  if (deps.version !== undefined) program.version(deps.version);
  const mandate = program
    .command("mandate")
    .description("create, show, list, revoke, prune and export mandates");

  signing(
    network(
      mandate
        .command("create")
        .description("install a mandate on its account, signed by the owner")
        .argument("<file>", "mandate JSON"),
    ),
  )
    .option("--out <path>", "where to copy the mandate JSON (default: ./mandates/<id>.json)")
    .action((file: string, opts) => createMandate(file, opts, deps));

  rule(
    network(
      mandate
        .command("show")
        .description("show the rule that holds a mandate, as the chain enforces it")
        .argument("[file]", "mandate JSON"),
    ),
  ).action((file: string | undefined, opts) => showMandate(file, opts, deps));

  network(
    mandate
      .command("list")
      .description("list the mandates on an account, as the chain holds them")
      .argument("[file]", "a mandate JSON, for its network and account"),
  )
    .option("--account <address>", "the account, when no mandate file is given")
    .option("--expired", "only the mandates that have expired")
    .action((file: string | undefined, opts) => listMandates(file, opts, deps));

  signing(
    network(
      mandate
        .command("prune")
        .description(
          "remove the expired mandates of an account, and any left without its period cap, signed by the owner",
        )
        .argument("[file]", "a mandate JSON, for its network and account"),
    ).option("--account <address>", "the account, when no mandate file is given"),
  ).action((file: string | undefined, opts) => pruneMandates(file, opts, deps));

  signing(
    rule(
      network(
        mandate
          .command("revoke")
          .description("remove a mandate's rule, signed by the owner")
          .argument("[file]", "mandate JSON"),
      ),
    ),
  ).action((file: string | undefined, opts) => revokeMandate(file, opts, deps));

  network(
    mandate
      .command("export")
      .description("write a mandate in another format")
      .argument("<file>", "mandate JSON")
      .requiredOption("--ap2", "as an AP2 Intent Mandate (a field mapping, not a credential)")
      .option("--out <path>", "file to write (default: print it)"),
  ).action((file: string, opts) => exportMandate(file, opts, deps));

  signing(
    program
      .command("account")
      .description("smart accounts")
      .command("create")
      .description("create an account the owner manages; the owner signs and pays the network fee")
      .requiredOption("--network <id>", "CAIP-2 network ID, such as stellar:testnet")
      .option(
        "--config <path>",
        "network config file (default: the networks.json this CLI was released with, not one in the current folder)",
      )
      .option("--rpc-url <url>", "RPC endpoint to use instead of the config's"),
  ).action((opts) => accountCreate(opts, deps));

  program
    .command("agent")
    .description("agent keys")
    .command("keygen")
    .description(
      "make a new agent key: the secret goes to a file, the public key is printed for the mandate",
    )
    .requiredOption("--network <id>", "CAIP-2 network ID, such as stellar:testnet")
    .requiredOption("--out <path>", "file to write the secret to; it must not exist")
    .action((opts) => agentKeygen(opts, deps));

  rule(
    network(
      program
        .command("check")
        .description(
          "say whether a payment by the agent would pass the mandate, and what is left. Sends nothing",
        )
        .argument("[file]", "mandate JSON"),
    ),
  )
    .requiredOption("--to <address>", "payee")
    .requiredOption("--amount <amount>", "amount in the mandate's asset, such as 12.5")
    .option("--asset <contract>", "the asset contract asked for (default: the mandate's)")
    .action((file: string | undefined, opts) => checkPayment(file, opts, deps));

  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (e) {
    // Commander has printed its own message.
    if (e instanceof CommanderError) return e.exitCode;
    if (e instanceof RefusedPayment) return 1;
    deps.err(`error: ${(e as Error).message}`);
    for (const line of e instanceof CliError ? e.details : []) deps.err(`  ${line}`);
    return 1;
  }
};
