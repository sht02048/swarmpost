#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";

import { protocol, type VersionOutput } from "../contract/index.ts";

const COMMANDS = new Map([
  ["new", "Create a team from a spec file without starting it"],
  ["start", "Start a team in the background"],
  ["list", "List your teams"],
  ["status", "Show a team and its agents"],
  ["chat", "Read the posts on a team's board"],
  ["say", "Send a human message to the lead, an agent, or a room"],
  ["stop", "Stop a team"],
  ["resume", "Bring back a team whose supervisor died"],
  ["clean", "Delete the folder of a finished team"],
]);

const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

const HELP = [
  "Usage: swarmpost <command> [options]",
  "",
  "Commands (none is implemented yet):",
  ...[...COMMANDS].map(([name, summary]) => `  ${name.padEnd(8)}${summary}`),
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

function runOptions(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      help: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      version: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
  } else if (values.version) {
    printVersion(values.json);
  } else {
    fail(HELP, EXIT_USAGE);
  }
}

function main(args: string[]): void {
  const command = args.find((arg) => !arg.startsWith("-"));
  if (command === undefined) {
    try {
      runOptions(args);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error), EXIT_USAGE);
    }
  } else if (COMMANDS.has(command)) {
    fail(`swarmpost ${command} is not implemented yet.`, EXIT_FAILURE);
  } else {
    fail(`Unknown command: ${command}\nRun swarmpost --help to see the commands.`, EXIT_USAGE);
  }
}

main(process.argv.slice(2));
