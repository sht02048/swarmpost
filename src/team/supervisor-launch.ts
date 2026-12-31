import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";

import type { TeamFolder } from "./folder.ts";
import { OperatorError } from "./operator-error.ts";

export const READY = "ready";
export const STOP_NOW_SIGNAL = "SIGQUIT";
export const WRAP_UP_SIGNAL = "SIGUSR2";
export const supervisorModeSchema = z.enum(["run", "resume", "end-orphans"]);

function waitUntilReady(supervisor: ChildProcess, team: TeamFolder): Promise<void> {
  const ready = once(supervisor, "message").then(() => undefined);
  const exited = once(supervisor, "exit").then(() => {
    throw new OperatorError(`The supervisor did not start. See ${team.supervisorLog}`);
  });
  return Promise.race([ready, exited]);
}

function keepAwakeWhileRunning(pid: number): void {
  const caffeinate = spawn("caffeinate", ["-w", String(pid)], { detached: true, stdio: "ignore" });
  caffeinate.on("error", (error) => {
    if (process.platform === "darwin") {
      console.error(`The Mac can sleep while the team runs: ${error.message}`);
    }
  });
  caffeinate.unref();
}

export async function launchSupervisor(
  team: TeamFolder,
  mode: z.infer<typeof supervisorModeSchema>,
): Promise<void> {
  const entry = join(import.meta.dirname, `supervisor-main${extname(import.meta.filename)}`);
  const log = openSync(team.supervisorLog, "a", 0o600);
  const supervisor = spawn(process.execPath, [entry, team.root, mode], {
    cwd: team.root,
    detached: true,
    stdio: ["ignore", log, log, "ipc"],
  });
  closeSync(log);
  await waitUntilReady(supervisor, team);
  supervisor.unref();
  if (mode !== "end-orphans" && supervisor.pid !== undefined) {
    keepAwakeWhileRunning(supervisor.pid);
  }
}
