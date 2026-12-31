import type { TeamFolder } from "./folder.ts";
import { LEAD } from "./lead.ts";
import { createLeadInput, readPrompt } from "./prompts.ts";
import type { AgentPlan } from "./roster.ts";

export function planLead(team: TeamFolder): AgentPlan {
  return {
    name: LEAD,
    soul: readPrompt("lead"),
    tools: [],
    createFirstInput: (folder) => createLeadInput(team, folder),
  };
}
