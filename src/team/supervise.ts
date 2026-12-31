import type { z } from "zod";

import { TeamDatabase } from "./database.ts";
import { openTeamFolder, type TeamFolder } from "./folder.ts";
import type { AgentPlan } from "./roster.ts";
import { Supervisor } from "./supervisor.ts";
import {
  READY,
  STOP_NOW_SIGNAL,
  type supervisorModeSchema,
  WRAP_UP_SIGNAL,
} from "./supervisor-launch.ts";
import { holdSupervisorLock } from "./supervisor-lock.ts";

function reportReady(): void {
  if (!process.connected) {
    return;
  }
  process.send?.(READY, undefined, undefined, () => {
    if (process.connected) {
      process.disconnect();
    }
  });
}

export async function supervise(
  root: string,
  mode: z.infer<typeof supervisorModeSchema>,
  planAgents: (team: TeamFolder) => AgentPlan[],
): Promise<void> {
  const team = openTeamFolder(root);
  using lock = holdSupervisorLock(team.supervisorLock);
  if (lock === undefined) {
    throw new Error("Another supervisor is running this team");
  }
  using database = new TeamDatabase(team.database);
  const now = new AbortController();
  const afterWrapUp = new AbortController();
  process.on(STOP_NOW_SIGNAL, () => now.abort());
  process.on(WRAP_UP_SIGNAL, () => afterWrapUp.abort());
  const supervisor = new Supervisor(team, database, {
    now: now.signal,
    afterWrapUp: afterWrapUp.signal,
  });
  const isStopped = (): boolean => now.signal.aborted || afterWrapUp.signal.aborted;
  if (mode === "run") {
    database.startTeam(process.pid);
  } else {
    database.setSupervisor(process.pid);
  }
  if (mode === "resume") {
    await supervisor.checkBeforeResume().catch((error: unknown) => {
      if (!isStopped()) {
        throw error;
      }
    });
  }
  if (mode === "end-orphans" || (mode === "resume" && isStopped())) {
    reportReady();
    await supervisor.endOrphans();
    return;
  }
  await supervisor.run(planAgents(team), reportReady);
}
