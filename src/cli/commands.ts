import { type CleanOutput, protocol, type TeamOutput, type TeamState } from "../contract/index.ts";
import { loadConfig } from "../team/config.ts";
import { OperatorError } from "../team/operator-error.ts";
import {
  cleanTeam,
  createTeam,
  listTeams,
  readStatus,
  startTeam,
  stopTeamNow,
} from "../team/teams.ts";
import { parseList, parseNew, parseStart, parseStop, parseTeam } from "./arguments.ts";
import { formatList, formatStatus } from "./format.ts";

interface Command {
  summary: string;
  usage: string;
  run?: (args: string[]) => void | Promise<void>;
}

function print(json: boolean, output: object, text: string): void {
  console.log(json ? JSON.stringify(output) : text);
}

function printTeam(json: boolean, name: string, state: TeamState, text: string): void {
  const output: TeamOutput = { protocol, team: { name, state } };
  print(json, output, text);
}

function runNew(args: string[]): void {
  const config = loadConfig();
  const { json, team } = parseNew(args, config);
  createTeam(config.teamsDir, team);
  printTeam(json, team.name, "starting", `Created team ${team.name}.`);
}

async function runStart(args: string[]): Promise<void> {
  const config = loadConfig();
  const { json, name, newTeam } = parseStart(args, config);
  if (newTeam !== undefined) {
    createTeam(config.teamsDir, newTeam);
  }
  const state = await startTeam(config.teamsDir, name);
  printTeam(json, name, state, `Started team ${name}. See it with: swarmpost status ${name}`);
}

function runList(args: string[]): void {
  const { json } = parseList(args);
  const output = listTeams(loadConfig().teamsDir);
  print(json, output, formatList(output));
}

function runStatus(args: string[]): void {
  const { json, name } = parseTeam(args);
  const output = readStatus(loadConfig().teamsDir, name);
  print(json, output, formatStatus(output));
}

async function runStop(args: string[]): Promise<void> {
  const { json, name, now } = parseStop(args);
  if (!now) {
    throw new OperatorError("Only stop --now works so far. It ends every agent at once.");
  }
  const state = await stopTeamNow(loadConfig().teamsDir, name);
  printTeam(json, name, state, `Team ${name} is ${state}.`);
}

function runClean(args: string[]): void {
  const { json, name } = parseTeam(args);
  cleanTeam(loadConfig().teamsDir, name);
  const output: CleanOutput = { protocol, cleaned: name };
  print(json, output, `Deleted team ${name}.`);
}

const TEAM_OPTIONS = "[--ref <text>] [--max-agents <n>] [--max-total <n>] [--hours <h>]";

export const COMMANDS = new Map<string, Command>([
  [
    "new",
    {
      summary: "Create a team from a spec file without starting it",
      usage: `new <team> --spec <file> ${TEAM_OPTIONS}`,
      run: runNew,
    },
  ],
  [
    "start",
    {
      summary: "Start a team in the background; with --spec, create it first",
      usage: `start <team> | start [<team>] --spec <file> ${TEAM_OPTIONS}`,
      run: runStart,
    },
  ],
  ["list", { summary: "List your teams", usage: "list", run: runList }],
  ["status", { summary: "Show a team and its agents", usage: "status <team>", run: runStatus }],
  ["chat", { summary: "Read the posts on a team's board (not implemented yet)", usage: "chat" }],
  [
    "say",
    {
      summary: "Send a human message to the lead, an agent, or a room (not implemented yet)",
      usage: "say",
    },
  ],
  ["stop", { summary: "Stop a team at once", usage: "stop <team> --now", run: runStop }],
  [
    "resume",
    {
      summary: "Bring back a team whose supervisor died (not implemented yet)",
      usage: "resume",
    },
  ],
  [
    "clean",
    { summary: "Delete the folder of a team that has ended", usage: "clean <team>", run: runClean },
  ],
]);
