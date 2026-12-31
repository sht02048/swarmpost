import { rm } from "node:fs/promises";
import { dirname } from "node:path";

import type { Board } from "../board/board.ts";
import type { AgentRecord, TeamDatabase } from "./database.ts";
import { agentFolder, type TeamFolder } from "./folder.ts";

export interface ResumePlan {
  resumed: AgentRecord[];
  left: string[];
}

const neverJoined = ({ conversationStarted, firstInput }: AgentRecord): boolean =>
  !conversationStarted && firstInput === null;

export async function sortForResume(
  team: TeamFolder,
  database: TeamDatabase,
  board: Board,
): Promise<ResumePlan> {
  const plan: ResumePlan = { resumed: [], left: [] };
  for (const agent of database.read()?.agents ?? []) {
    if (agent.state === "gone") {
      continue;
    }
    if (neverJoined(agent)) {
      database.removeAgent(agent.name);
      await rm(dirname(agentFolder(team, agent.name).work), { recursive: true, force: true });
    } else if (board.isAgent(agent.name)) {
      plan.resumed.push(agent);
    } else {
      database.endAgent(agent.name, "gone");
      plan.left.push(agent.name);
    }
  }
  return plan;
}
