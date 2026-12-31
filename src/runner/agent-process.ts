import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Writable } from "node:stream";

import { createUserMessage, deliver } from "../delivery/input.ts";
import type { AgentActivity } from "../team/database.ts";
import type { AgentFolder } from "../team/folder.ts";
import { ActivityTracker } from "./events.ts";
import { endProcessGroup } from "./process-group.ts";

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
    "--setting-sources=",
    "--strict-mcp-config",
    "--append-system-prompt-file",
    folder.systemPrompt,
  ];
}

export class AgentProcess {
  readonly exited: Promise<string>;
  readonly #child: ChildProcess;
  readonly #stdin: Writable;
  readonly #inputLog: string;
  readonly #tracker = new ActivityTracker();
  readonly #onActivity: (activity: AgentActivity) => void;

  constructor(launch: AgentLaunch, onActivity: (activity: AgentActivity) => void) {
    this.#inputLog = launch.folder.inputLog;
    this.#onActivity = onActivity;
    const errorLog = openSync(launch.folder.errorLog, "a", 0o600);
    this.#child = spawn(launch.command, createArguments(launch), {
      cwd: launch.folder.work,
      env: launch.environment,
      detached: true,
      stdio: ["pipe", "pipe", errorLog],
    });
    closeSync(errorLog);
    this.exited = this.#watchExit();
    const { stdin, stdout } = this.#child;
    if (stdin === null || stdout === null) {
      throw new Error("The agent has no stdin or stdout");
    }
    this.#stdin = stdin;
    stdin.on("error", (error) => console.error(`stdin: ${error.message}`));
    createInterface({ input: stdout }).on("line", (line) => {
      const activity = this.#tracker.readLine(line);
      if (activity !== undefined) {
        this.#onActivity(activity);
      }
    });
  }

  async send(content: string): Promise<void> {
    this.#onActivity(this.#tracker.receiveInput());
    await deliver({ stdin: this.#stdin, log: this.#inputLog }, createUserMessage(content));
  }

  async end(): Promise<void> {
    if (this.#child.pid !== undefined) {
      await endProcessGroup(this.#child.pid);
    }
  }

  async #watchExit(): Promise<string> {
    try {
      await once(this.#child, "close");
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    const { exitCode, signalCode } = this.#child;
    return signalCode === null ? `exit code ${exitCode}` : `signal ${signalCode}`;
  }
}
