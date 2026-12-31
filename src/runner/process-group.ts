import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { hasErrorCode } from "../team/operator-error.ts";

const TERMINATION_GRACE_MS = 3_000;
const POLL_MS = 50;

const execFileAsync = promisify(execFile);

function signalGroup(leader: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-leader, signal);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ESRCH") || hasErrorCode(error, "EPERM")) {
      return false;
    }
    throw error;
  }
}

export async function endProcessGroup(leader: number): Promise<void> {
  signalGroup(leader, "SIGTERM");
  const deadline = Date.now() + TERMINATION_GRACE_MS;
  while (signalGroup(leader, 0) && Date.now() < deadline) {
    await delay(POLL_MS);
  }
  signalGroup(leader, "SIGKILL");
}

export async function findAgentProcesses(sessionIds: string[]): Promise<number[]> {
  const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,command="], {
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  return stdout
    .split("\n")
    .filter((line) => sessionIds.some((id) => line.includes(`--session-id ${id}`)))
    .map((line) => Number.parseInt(line, 10));
}
