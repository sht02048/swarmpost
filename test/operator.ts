import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { listOutputSchema, type StatusOutput, statusOutputSchema } from "../src/contract/index.ts";
import { type Record, recordSchema, type ScenarioInput } from "./fake-claude-format.ts";

const MAIN = join(import.meta.dirname, "../src/cli/main.ts");
const FAKE_CLAUDE = join(import.meta.dirname, "fake-claude.ts");
const WAIT_TIMEOUT_MS = 25_000;
const POLL_MS = 50;

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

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
          env: { HOME: this.home, PATH: `${join(this.root, "bin")}:/usr/bin:/bin`, ...environment },
        },
        (_, stdout, stderr) => resolve({ status: child.exitCode ?? -1, stdout, stderr }),
      );
    });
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
    return readFileSync(this.#record, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => recordSchema.parse(JSON.parse(line)));
  }

  starts(): StartRecord[] {
    return this.records().filter((record) => record.kind === "start");
  }

  stdinLines(): string[] {
    return this.records().flatMap((record) => (record.kind === "stdin" ? [record.line] : []));
  }

  caffeinateCalls(): string[] {
    return existsSync(this.#caffeinateLog)
      ? readFileSync(this.#caffeinateLog, "utf8").trimEnd().split("\n")
      : [];
  }
}
