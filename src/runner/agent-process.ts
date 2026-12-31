import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, fstatSync, openSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import {
  AgentInput,
  createInterrupt,
  createUserMessage,
  type UserMessage,
} from "../delivery/input.ts";
import type { AgentActivity } from "../team/database.ts";
import type { AgentFolder } from "../team/folder.ts";
import { describeError } from "../team/operator-error.ts";
import { ActivityTracker } from "./events.ts";
import { ProcessTree, signalGroup, TERMINATION_GRACE_MS } from "./process-tree.ts";
import type { Usage } from "./usage.ts";

const TREE_REFRESH_MS = 2_000;
const OUTPUT_DRAIN_MS = 1_000;
const TURN_POLL_MS = 50;
const LONGEST_SILENCE_POLL_MS = 1_000;
const NO_ANSWER = "it gave no output for too long and did not answer an interrupt";
const INTERRUPTED =
  "You were interrupted, because you gave no output for a long time. Check how your last command ended, then go on with your task. Run long commands in the background.";

export interface AgentLaunch {
  command: string;
  sessionId: string;
  isNewConversation: boolean;
  folder: AgentFolder;
  environment: Record<string, string>;
  earlierUsage: Usage;
  silence: { longestMs: number; answerMs: number };
}

export interface AgentHandlers {
  onActivity: (activity: AgentActivity) => void;
  onOutput: () => void;
  onError: (error: unknown) => void;
}

function createArguments({ sessionId, isNewConversation, folder }: AgentLaunch): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    isNewConversation ? "--session-id" : "--resume",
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
  readonly errorLogStart: number;
  readonly #child: ChildProcess;
  readonly #input: AgentInput;
  readonly #tree: ProcessTree | undefined;
  readonly #tracker: ActivityTracker;
  readonly #handlers: AgentHandlers;
  #ended: Promise<void> | undefined;
  #endedFor: string | undefined;

  constructor(launch: AgentLaunch, handlers: AgentHandlers) {
    this.#handlers = handlers;
    this.#tracker = new ActivityTracker(launch.earlierUsage);
    const errorLog = openSync(launch.folder.errorLog, "a", 0o600);
    this.errorLogStart = fstatSync(errorLog).size;
    this.#child = spawn(launch.command, createArguments(launch), {
      cwd: launch.folder.work,
      env: launch.environment,
      detached: true,
      stdio: ["pipe", "pipe", errorLog],
    });
    closeSync(errorLog);
    this.#tree = this.#child.pid === undefined ? undefined : new ProcessTree(this.#child.pid);
    this.exited = this.#watchExit();
    const { stdin, stdout } = this.#child;
    if (stdin === null || stdout === null) {
      throw new Error("The agent has no stdin or stdout");
    }
    this.#input = new AgentInput(stdin, launch.folder.inputLog);
    createInterface({ input: stdout }).on("line", (line) => this.#readOutput(line));
    if (this.#tree !== undefined) {
      void this.#followTree();
      this.#watchSilence(launch.silence).catch(handlers.onError);
    }
  }

  send(message: UserMessage): Promise<boolean> {
    this.#handlers.onActivity(this.#tracker.receiveInput());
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

  #readOutput(line: string): void {
    const activity = this.#tracker.readLine(line);
    if (activity !== undefined) {
      this.#handlers.onActivity(activity);
      this.#handlers.onOutput();
    }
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

  async #watchSilence({ longestMs, answerMs }: AgentLaunch["silence"]): Promise<void> {
    while (this.#isRunning() && this.#ended === undefined) {
      const quietMs = this.#tracker.isWorking ? Date.now() - this.#tracker.quietSince : 0;
      if (quietMs < longestMs) {
        const left = Math.min(longestMs - quietMs, LONGEST_SILENCE_POLL_MS);
        await delay(left, undefined, { ref: false });
      } else if (await this.#interrupt(answerMs)) {
        await this.send(createUserMessage(INTERRUPTED));
      } else if (this.#isRunning()) {
        this.#endedFor ??= NO_ANSWER;
        await this.end();
      }
    }
  }

  async #interrupt(answerMs: number): Promise<boolean> {
    const quietSince = this.#tracker.quietSince;
    const deadline = Date.now() + answerMs;
    this.#input.send(createInterrupt()).catch(this.#handlers.onError);
    while (this.#isRunning() && Date.now() < deadline) {
      if (this.#tracker.quietSince !== quietSince) {
        return true;
      }
      await delay(TURN_POLL_MS, undefined, { ref: false });
    }
    return false;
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
    return (
      this.#endedFor ?? (signalCode === null ? `exit code ${exitCode}` : `signal ${signalCode}`)
    );
  }
}
