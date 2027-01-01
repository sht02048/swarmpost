import {
  type CleanOutput,
  protocol,
  type SayOutput,
  type TeamOutput,
  type TeamState,
} from "../contract/index.ts";
import { loadConfig } from "../team/config.ts";
import type { NewTeam } from "../team/folder.ts";
import {
  cleanTeam,
  createTeam,
  listTeams,
  readChat,
  readStatus,
  resumeTeam,
  sayToTeam,
  startTeam,
  stopTeam,
  waitForEnd,
} from "../team/teams.ts";
import { SECOND_MS } from "../team/timer.ts";
import {
  parseChat,
  parseList,
  parseNew,
  parseSay,
  parseStart,
  parseStatus,
  parseStop,
  parseTeam,
} from "./arguments.ts";
import { formatChat, formatList, formatStatus } from "./format.ts";

interface Command {
  summary: string;
  usage: string;
  run: (args: string[]) => void | Promise<void>;
}

function print(json: boolean, output: object, text: string): void {
  console.log(json ? JSON.stringify(output) : text);
}

function printTeam(json: boolean, name: string, state: TeamState, text: string): void {
  const output: TeamOutput = { protocol, team: { name, state } };
  print(json, output, text);
}

async function createNewTeam(teamsDir: string, team: NewTeam): Promise<void> {
  if (team.repository !== null && process.platform !== "darwin") {
    console.error(
      "Agents can reach the team's repository only on macOS, so they cannot push here.",
    );
  }
  await createTeam(teamsDir, team);
}

async function runNew(args: string[]): Promise<void> {
  const config = loadConfig();
  const { json, team } = parseNew(args, config);
  await createNewTeam(config.teamsDir, team);
  printTeam(json, team.name, "starting", `Created team ${team.name}.`);
}

async function runStart(args: string[]): Promise<void> {
  const config = loadConfig();
  const { json, name, newTeam } = parseStart(args, config);
  if (newTeam !== undefined) {
    await createNewTeam(config.teamsDir, newTeam);
  }
  const state = await startTeam(config.teamsDir, name);
  printTeam(json, name, state, `Started team ${name}. See it with: swarmpost status ${name}`);
}

function runList(args: string[]): void {
  const { json } = parseList(args);
  const output = listTeams(loadConfig().teamsDir);
  print(json, output, formatList(output));
}

async function runStatus(args: string[]): Promise<void> {
  const { json, name, wait } = parseStatus(args);
  const { teamsDir } = loadConfig();
  const output = wait ? await waitForEnd(teamsDir, name) : readStatus(teamsDir, name);
  print(json, output, formatStatus(output));
}

function runChat(args: string[]): void {
  const { json, name, after } = parseChat(args);
  const output = readChat(loadConfig().teamsDir, name, after);
  print(json, output, formatChat(output));
}

async function runSay(args: string[]): Promise<void> {
  const { json, name, request } = parseSay(args);
  const post = await sayToTeam(loadConfig().teamsDir, name, request);
  const output: SayOutput = { protocol, post };
  print(json, output, `Posted ${post.seq} in ${post.room}.`);
}

async function runStop(args: string[]): Promise<void> {
  const { json, name, now } = parseStop(args);
  const { teamsDir, stopGraceSeconds } = loadConfig();
  const wrapUp = {
    graceMs: stopGraceSeconds * SECOND_MS,
    onStart: () => {
      if (!json) {
        console.error(`The agents get ${stopGraceSeconds} seconds to commit and push.`);
      }
    },
  };
  const state = await stopTeam(teamsDir, name, now ? null : wrapUp);
  printTeam(json, name, state, `Team ${name} is ${state}.`);
}

async function runResume(args: string[]): Promise<void> {
  const { json, name } = parseTeam(args);
  const state = await resumeTeam(loadConfig().teamsDir, name);
  printTeam(json, name, state, `Resumed team ${name}. See it with: swarmpost status ${name}`);
}

function runClean(args: string[]): void {
  const { json, name } = parseTeam(args);
  cleanTeam(loadConfig().teamsDir, name);
  const output: CleanOutput = { protocol, cleaned: name };
  print(json, output, `Deleted team ${name}.`);
}

const TEAM_OPTIONS =
  "[--repo <address or path> --base <branch>] [--ref <text>] [--max-agents <n>] [--max-total <n>] [--hours <h>] [--idle-minutes <m>]";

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
  [
    "status",
    {
      summary: "Show a team and its agents; with --wait, once the team has ended",
      usage: "status <team> [--wait]",
      run: runStatus,
    },
  ],
  [
    "chat",
    {
      summary: "Read the posts on a team's board",
      usage: "chat <team> [--after <n>]",
      run: runChat,
    },
  ],
  [
    "say",
    {
      summary: "Send a human message to the lead, an agent, or a room",
      usage: 'say <team> "<text>" [--to <name> | --room <room>]',
      run: runSay,
    },
  ],
  [
    "stop",
    {
      summary: "Let a team commit and push, then stop it; with --now, stop it at once",
      usage: "stop <team> [--now]",
      run: runStop,
    },
  ],
  [
    "resume",
    {
      summary: "Bring back a team whose supervisor died, with every agent that had not left",
      usage: "resume <team>",
      run: runResume,
    },
  ],
  [
    "clean",
    { summary: "Delete the folder of a team that has ended", usage: "clean <team>", run: runClean },
  ],
]);
