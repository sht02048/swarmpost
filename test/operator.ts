import { execFile, spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

import {
  type ChatOutput,
  chatOutputSchema,
  listOutputSchema,
  type Report,
  reportSchema,
  type StatusOutput,
  statusOutputSchema,
} from "../src/contract/index.ts";
import { BoardClient } from "./board-client.ts";
import { type Record, recordSchema, type ScenarioInput } from "./fake-claude-format.ts";

const MAIN = join(import.meta.dirname, "../src/cli/main.ts");
const CREW = join(import.meta.dirname, "crew-supervisor.ts");
const FAKE_CLAUDE = join(import.meta.dirname, "fake-claude.ts");
const WAIT_TIMEOUT_MS = 25_000;
const POLL_MS = 50;

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

const userInputSchema = z
  .looseObject({ type: z.literal("user"), message: z.object({ content: z.string() }) })
  .transform(({ message, ...rest }) => ({ ...rest, content: message.content }));

export type UserInput = z.infer<typeof userInputSchema>;

type StartRecord = Extract<Record, { kind: "start" }>;

function writeCommand(path: string, script: string): void {
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

export async function waitFor<T>(what: string, read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await delay(POLL_MS);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class Operator implements AsyncDisposable {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "swarmpost-")));
  readonly home = join(this.root, "home");
  readonly configDir = join(this.home, ".config/swarmpost");
  readonly teamsDir = join(this.home, ".local/share/swarmpost/teams");
  readonly claude = join(this.root, "bin/claude");
  readonly #scenario = join(this.root, "scenario.json");
  readonly #record = join(this.root, "record.jsonl");
  readonly #caffeinateLog = join(this.root, "caffeinate.log");

  constructor(scenario: ScenarioInput = {}) {
    mkdirSync(join(this.root, "bin"));
    mkdirSync(this.configDir, { recursive: true });
    symlinkSync(process.execPath, join(this.root, "bin/node"));
    writeCommand(
      this.claude,
      `FAKE_CLAUDE_SCENARIO='${this.#scenario}' FAKE_CLAUDE_RECORD='${this.#record}' exec '${process.execPath}' '${FAKE_CLAUDE}' "$@"`,
    );
    this.installCommand("caffeinate", `echo "$@" >> '${this.#caffeinateLog}'`);
    this.playScenario(scenario);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    for (const { name } of (await this.list()).teams) {
      await this.run("stop", name, "--now");
    }
    for (const pid of [...this.starts().map(({ pid }) => pid), ...this.toolProcesses()]) {
      if (isAlive(pid)) {
        process.kill(pid, "SIGKILL");
      }
    }
    rmSync(this.root, { recursive: true, force: true });
  }

  installCommand(name: string, script: string): void {
    writeCommand(join(this.root, "bin", name), script);
  }

  playScenario(scenario: ScenarioInput): void {
    writeFileSync(this.#scenario, JSON.stringify(scenario));
  }

  release(): void {
    writeFileSync(`${this.#record}.release`, "");
  }

  toolProcesses(): number[] {
    return this.records().flatMap((record) => (record.kind === "spawn" ? [record.pid] : []));
  }

  writeConfig(toml: string): void {
    writeFileSync(join(this.configDir, "config.toml"), toml);
  }

  writeSecret(name: string, value: string, mode: number): void {
    const directory = join(this.configDir, "secrets");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, name), value);
    chmodSync(join(directory, name), mode);
  }

  writeSpec(text: string, name = "spec.md"): string {
    const path = join(this.root, name);
    writeFileSync(path, text);
    return path;
  }

  run(...args: string[]): Promise<CommandResult> {
    return this.runWith({}, ...args);
  }

  runWith(environment: NodeJS.ProcessEnv, ...args: string[]): Promise<CommandResult> {
    return new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [MAIN, ...args],
        {
          cwd: this.root,
          env: { ...this.#environment(), ...environment },
        },
        (_, stdout, stderr) => resolve({ status: child.exitCode ?? -1, stdout, stderr }),
      );
    });
  }

  async startCrew(team: string, peers: string[]): Promise<void> {
    await this.run("new", team, "--spec", this.writeSpec("1. Print hello."));
    const root = join(this.teamsDir, team);
    const log = openSync(join(root, "logs/supervisor.log"), "a", 0o600);
    spawn(process.execPath, [CREW, root, ...peers], {
      cwd: this.root,
      env: this.#environment(),
      stdio: ["ignore", log, log],
    });
    closeSync(log);
    await this.waitForStatus(
      team,
      "idle with its whole crew",
      ({ team: { state }, agents }) => state === "idle" && agents.length === peers.length + 1,
    );
  }

  #environment(): NodeJS.ProcessEnv {
    return { HOME: this.home, PATH: `${join(this.root, "bin")}:/usr/bin:/bin` };
  }

  async chat(team: string, ...options: string[]): Promise<ChatOutput> {
    const { stdout, stderr } = await this.run("chat", team, ...options, "--json");
    if (stdout === "") {
      throw new Error(stderr);
    }
    return chatOutputSchema.parse(JSON.parse(stdout));
  }

  openBoardAs(team: string, agent: string): Promise<BoardClient> {
    return BoardClient.fromConfig(join(this.teamsDir, team, "state/agents", agent, "mcp.json"));
  }

  writePlan(team: string, text: string): void {
    writeFileSync(join(this.teamsDir, team, "shared/PLAN.md"), text);
  }

  readReportText(team: string): string {
    return readFileSync(join(this.teamsDir, team, "report.md"), "utf8");
  }

  readReport(team: string): Report {
    const text = readFileSync(join(this.teamsDir, team, "report.json"), "utf8");
    return reportSchema.parse(JSON.parse(text));
  }

  readLog(team: string, name: string): string {
    return readFileSync(join(this.teamsDir, team, "logs", name), "utf8");
  }

  async status(team: string): Promise<StatusOutput> {
    const { stdout, stderr } = await this.run("status", team, "--json");
    if (stdout === "") {
      throw new Error(stderr);
    }
    return statusOutputSchema.parse(JSON.parse(stdout));
  }

  async list() {
    return listOutputSchema.parse(JSON.parse((await this.run("list", "--json")).stdout));
  }

  async waitForStatus(
    team: string,
    what: string,
    matches: (status: StatusOutput) => boolean,
  ): Promise<StatusOutput> {
    try {
      return await waitFor(`${team} to be ${what}`, async () => {
        const status = await this.status(team);
        return matches(status) ? status : undefined;
      });
    } catch (error) {
      const log = join(this.teamsDir, team, "logs/supervisor.log");
      const text = existsSync(log) ? readFileSync(log, "utf8") : "there is no log";
      throw new Error(`${String(error)}\nSupervisor log: ${text}`, { cause: error });
    }
  }

  waitForState(team: string, state: StatusOutput["team"]["state"]): Promise<StatusOutput> {
    return this.waitForStatus(team, state, (status) => status.team.state === state);
  }

  records(): Record[] {
    if (!existsSync(this.#record)) {
      return [];
    }
    const completeLines = readFileSync(this.#record, "utf8").split("\n").slice(0, -1);
    return completeLines.map((line) => recordSchema.parse(JSON.parse(line)));
  }

  starts(): StartRecord[] {
    return this.records().filter((record) => record.kind === "start");
  }

  startsOf(agent: string): StartRecord[] {
    return this.starts().filter((start) => start.agent === agent);
  }

  stdinLines(agent = "lead"): string[] {
    return this.records().flatMap((record) =>
      record.kind === "stdin" && record.agent === agent ? [record.line] : [],
    );
  }

  postsGivenTo(agent: string): UserInput[] {
    return this.stdinLines(agent)
      .slice(1)
      .map((line) => userInputSchema.parse(JSON.parse(line)));
  }

  waitForPosts(agent: string, count: number): Promise<UserInput[]> {
    return waitFor(`${agent} to get ${count} posts`, async () => {
      const posts = this.postsGivenTo(agent);
      return posts.length >= count ? posts : undefined;
    });
  }

  waitUntilGiven(agent: string, isLast: (post: UserInput) => boolean): Promise<UserInput[]> {
    return waitFor(`the last post for ${agent}`, async () => {
      const posts = this.postsGivenTo(agent);
      return posts.some(isLast) ? posts : undefined;
    });
  }

  inputsOfRun(agent: string, run: number): string[] {
    const records = this.records();
    const start = records.filter((entry) => entry.kind === "start" && entry.agent === agent)[run];
    return start === undefined
      ? []
      : records
          .slice(records.indexOf(start))
          .flatMap((entry) =>
            entry.kind === "stdin" && entry.agent === agent ? [entry.line] : [],
          );
  }

  async killSupervisor(team: string, signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    const call = await waitFor("caffeinate", async () => this.caffeinateCalls().at(-1));
    process.kill(Number(call.slice(3)), signal);
    await this.waitForStatus(
      team,
      "without a supervisor",
      (status) => status.team.supervisor === "missing",
    );
  }

  caffeinateCalls(): string[] {
    return existsSync(this.#caffeinateLog)
      ? readFileSync(this.#caffeinateLog, "utf8").trimEnd().split("\n")
      : [];
  }
}
