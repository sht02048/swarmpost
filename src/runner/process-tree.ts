import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { hasErrorCode } from "../team/operator-error.ts";

export const TERMINATION_GRACE_MS = 3_000;
const KILL_GRACE_MS = 2_000;
const POLL_MS = 100;
const CLOCK_CORRECTION_MS = 2_000;
const PROCESS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/;

const execFileAsync = promisify(execFile);

interface ProcessEntry {
  pid: number;
  parent: number;
  group: number;
  startedAt: number;
}

async function runPs(columns: string): Promise<string[]> {
  const { stdout } = await execFileAsync("ps", ["-axww", "-o", columns], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  return stdout.split("\n");
}

async function listProcesses(): Promise<ProcessEntry[]> {
  return (await runPs("pid=,ppid=,pgid=,stat=,lstart=")).flatMap((line) => {
    const [, pid, parent, group, state, startedAt] = PROCESS_LINE.exec(line) ?? [];
    return startedAt === undefined || state?.startsWith("Z") === true
      ? []
      : [
          {
            pid: Number(pid),
            parent: Number(parent),
            group: Number(group),
            startedAt: Date.parse(`${startedAt} UTC`),
          },
        ];
  });
}

export function signalGroup(group: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-group, signal);
  } catch (error) {
    if (!hasErrorCode(error, "ESRCH") && !hasErrorCode(error, "EPERM")) {
      throw error;
    }
  }
}

export class ProcessTree {
  readonly #root: number;
  #members: Map<number, number> | undefined;
  #reading: Promise<unknown> = Promise.resolve();

  constructor(root: number) {
    this.#root = root;
  }

  refresh(): Promise<Set<number>> {
    const reading = this.#reading.then(() => this.#read());
    this.#reading = reading.catch(() => undefined);
    return reading;
  }

  #isKnown({ pid, group, startedAt }: ProcessEntry): boolean {
    if (pid !== this.#root && group === this.#root) {
      return true;
    }
    if (this.#members === undefined) {
      return pid === this.#root;
    }
    const known = this.#members.get(pid);
    return known !== undefined && Math.abs(known - startedAt) <= CLOCK_CORRECTION_MS;
  }

  async #read(): Promise<Set<number>> {
    const processes = await listProcesses();
    const members = processes.filter((entry) => this.#isKnown(entry));
    const pids = new Set(members.map(({ pid }) => pid));
    for (const member of members) {
      for (const child of processes) {
        if (child.parent === member.pid && !pids.has(child.pid)) {
          pids.add(child.pid);
          members.push(child);
        }
      }
    }
    this.#members = new Map(members.map(({ pid, startedAt }) => [pid, startedAt]));
    return new Set(members.map(({ group }) => group));
  }

  async end(): Promise<void> {
    if (!(await this.#signalUntilGone("SIGTERM", TERMINATION_GRACE_MS))) {
      await this.#signalUntilGone("SIGKILL", KILL_GRACE_MS);
    }
  }

  async #signalUntilGone(signal: NodeJS.Signals, graceMs: number): Promise<boolean> {
    const deadline = Date.now() + graceMs;
    const signalled = new Set<number>();
    for (;;) {
      const groups = await this.refresh();
      if (groups.size === 0) {
        return true;
      }
      if (Date.now() > deadline) {
        return false;
      }
      for (const group of groups) {
        if (!signalled.has(group)) {
          signalGroup(group, signal);
          signalled.add(group);
        }
      }
      await delay(POLL_MS);
    }
  }
}

export async function findAgentProcesses(sessionIds: string[]): Promise<number[]> {
  return (await runPs("pid=,pgid=,command="))
    .filter((line) =>
      sessionIds.some(
        (id) => line.includes(`--session-id ${id}`) || line.includes(`--resume ${id}`),
      ),
    )
    .flatMap((line) => {
      const [pid, group] = line.trim().split(/\s+/);
      return pid !== undefined && pid === group ? [Number(pid)] : [];
    });
}
