import { TeamDatabase } from "./database.ts";
import { openTeamFolder } from "./folder.ts";
import { Supervisor } from "./supervisor.ts";
import { holdSupervisorLock } from "./supervisor-lock.ts";
import { READY, supervisorModeSchema } from "./supervisor-launch.ts";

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

async function main(root: string, mode: string): Promise<void> {
  const team = openTeamFolder(root);
  using lock = holdSupervisorLock(team.supervisorLock);
  if (lock === undefined) {
    throw new Error("Another supervisor is running this team");
  }
  using database = new TeamDatabase(team.database);
  const stop = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => stop.abort());
  }
  const supervisor = new Supervisor(team, database, stop.signal);
  if (supervisorModeSchema.parse(mode) === "end-orphans") {
    reportReady();
    await supervisor.endOrphans();
    return;
  }
  database.startTeam(process.pid);
  reportReady();
  await supervisor.run();
}

const [root = "", mode = ""] = process.argv.slice(2);
await main(root, mode);
