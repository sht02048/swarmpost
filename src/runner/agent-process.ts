import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { AgentInput, type UserMessage } from "../delivery/input.ts";
import type { AgentActivity } from "../team/database.ts";
import type { AgentFolder } from "../team/folder.ts";
import { describeError } from "../team/operator-error.ts";
import { ActivityTracker } from "./events.ts";
import { ProcessTree, signalGroup, TERMINATION_GRACE_MS } from "./process-tree.ts";

const TREE_REFRESH_MS = 2_000;
const OUTPUT_DRAIN_MS = 1_000;
const TURN_POLL_MS = 50;

export interface AgentLaunch {
  command: string;
  sessionId: string;
  folder: AgentFolder;
  environment: Record<string, string>;
}

function createArguments({ sessionId, folder }: AgentLaunch): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--session-id",
    sessionId,
    "--settings",
    folder.settings,
    "--mcp-config",
    folder.mcpConfig,
    "--setting-sources=",
    "--strict-mcp-config",
    "--append-system-prompt-file",
    folder.systemPrompt,
  ];
}

export class AgentProcess {
  readonly exited: Promise<string>;
  readonly #child: ChildProcess;
  readonly #input: AgentInput;
  readonly #tree: ProcessTree | undefined;
  readonly #tracker = new ActivityTracker();
  readonly #onActivity: (activity: AgentActivity) => void;
  #ended: Promise<void> | undefined;

  constructor(launch: AgentLaunch, onActivity: (activity: AgentActivity) => void) {
    this.#onActivity = onActivity;
    const errorLog = openSync(launch.folder.errorLog, "a", 0o600);
    this.#child = spawn(launch.command, createArguments(launch), {
      cwd: launch.folder.work,
      env: launch.environment,
      detached: true,
      stdio: ["pipe", "pipe", errorLog],
    });
    closeSync(errorLog);
    this.#tree = this.#child.pid === undefined ? undefined : new ProcessTree(this.#child.pid);
    this.exited = this.#watchExit();
    if (this.#tree !== undefined) {
      void this.#followTree();
    }
    const { stdin, stdout } = this.#child;
    if (stdin === null || stdout === null) {
      throw new Error("The agent has no stdin or stdout");
    }
    this.#input = new AgentInput(stdin, launch.folder.inputLog);
    createInterface({ input: stdout }).on("line", (line) => {
      const activity = this.#tracker.readLine(line);
      if (activity !== undefined) {
        this.#onActivity(activity);
      }
    });
  }

  send(message: UserMessage): Promise<boolean> {
    this.#onActivity(this.#tracker.receiveInput());
    return this.#input.send(message);
  }

  async finishTurn(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.#tracker.isWorking && this.#isRunning() && Date.now() < deadline) {
      await delay(TURN_POLL_MS, undefined, { ref: false });
    }
  }

  end(): Promise<void> {
    this.#ended ??= this.#endEverything();
    return this.#ended;
  }

  async #endEverything(): Promise<void> {
    try {
      await this.#tree?.end();
    } catch (error) {
      console.error(`Could not end the agent's processes: ${describeError(error)}`);
    }
    await this.#endOwnGroup();
  }

  #isRunning(): boolean {
    return this.#child.exitCode === null && this.#child.signalCode === null;
  }

  async #endOwnGroup(): Promise<void> {
    const { pid } = this.#child;
    if (pid === undefined || !this.#isRunning()) {
      return;
    }
    signalGroup(pid, "SIGTERM");
    await Promise.race([this.exited, delay(TERMINATION_GRACE_MS, undefined, { ref: false })]);
    if (this.#isRunning()) {
      signalGroup(pid, "SIGKILL");
    }
  }

  async #followTree(): Promise<void> {
    while (this.#isRunning()) {
      try {
        await this.#tree?.refresh();
      } catch (error) {
        console.error(`Could not list the agent's processes: ${describeError(error)}`);
      }
      await delay(TREE_REFRESH_MS, undefined, { ref: false });
    }
  }

  async #watchExit(): Promise<string> {
    const closed = once(this.#child, "close").catch(() => undefined);
    try {
      await once(this.#child, "exit");
    } catch (error) {
      return describeError(error);
    }
    await Promise.race([closed, delay(OUTPUT_DRAIN_MS, undefined, { ref: false })]);
    this.#child.stdout?.destroy();
    const { exitCode, signalCode } = this.#child;
    return signalCode === null ? `exit code ${exitCode}` : `signal ${signalCode}`;
  }
}
