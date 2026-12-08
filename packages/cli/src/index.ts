#!/usr/bin/env node
import { nodeDeps } from "./io.js";
import { run } from "./program.js";

process.exitCode = await run(process.argv.slice(2), nodeDeps());
