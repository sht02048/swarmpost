#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";

import { protocol, type VersionOutput } from "../contract/index.ts";
import { describeError, OperatorError } from "../team/operator-error.ts";
import { COMMANDS } from "./commands.ts";
import { UsageError } from "./usage-error.ts";

const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

const HELP = [
  "Usage: swarmpost <command> [options]",
  "",
  "Commands:",
  ...[...COMMANDS].map(([name, { summary }]) => `  ${name.padEnd(8)}${summary}`),
  "",
  "Usage of each command:",
  ...[...COMMANDS.values()]
    .filter(({ run }) => run !== undefined)
    .map(({ usage }) => `  swarmpost ${usage} [--json]`),
  "",
  "Options:",
  "  --version  Print the version",
  "  --json     Print JSON instead of text",
  "  --help     Print this help",
].join("\n");

function readVersion(): string {
  const manifest = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
  return z.object({ version: z.string() }).parse(JSON.parse(manifest)).version;
}

function fail(message: string, exitCode: number): void {
  console.error(message);
  process.exitCode = exitCode;
}

function printVersion(json: boolean): void {
  const version = readVersion();
  const output: VersionOutput = { protocol, version };
  console.log(json ? JSON.stringify(output) : version);
}

function parseOptions(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        help: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        version: { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    throw new UsageError(describeError(error));
  }
}

function runOptions(args: string[]): void {
  const values = parseOptions(args);
  if (values.help) {
    console.log(HELP);
  } else if (values.version) {
    printVersion(values.json);
  } else {
    fail(HELP, EXIT_USAGE);
  }
}

async function runCommand(name: string, args: string[]): Promise<void> {
  const command = COMMANDS.get(name);
  if (command === undefined) {
    throw new UsageError(`Unknown command: ${name}\nRun swarmpost --help to see the commands.`);
  }
  if (command.run === undefined) {
    throw new OperatorError(`swarmpost ${name} is not implemented yet.`);
  }
  await command.run(args);
}

async function main(args: string[]): Promise<void> {
  const index = args.findIndex((arg) => !arg.startsWith("-"));
  const name = args[index];
  try {
    if (name === undefined) {
      runOptions(args);
    } else {
      await runCommand(name, args.toSpliced(index, 1));
    }
  } catch (error) {
    if (error instanceof UsageError) {
      fail(error.message, EXIT_USAGE);
    } else if (error instanceof OperatorError) {
      fail(error.message, EXIT_FAILURE);
    } else {
      throw error;
    }
  }
}

await main(process.argv.slice(2));
