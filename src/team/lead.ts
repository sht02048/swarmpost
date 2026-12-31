import { readFileSync } from "node:fs";

import { type AgentFolder, readSpec, type TeamFolder } from "./folder.ts";
import type { AgentPlan } from "./supervisor.ts";

export const LEAD = "lead";

const readPrompt = (name: string): string =>
  readFileSync(new URL(`../../prompts/${name}.md`, import.meta.url), "utf8").trim();

export function planLead(team: TeamFolder): AgentPlan {
  return {
    name: LEAD,
    soul: readPrompt("lead"),
    createFirstInput: (folder) => createFirstInput(team, folder),
  };
}

export function createSystemPrompt(soul: string): string {
  return `${readPrompt("common-rules")}\n\n# Your soul\n\n${soul}\n`;
}

function createFirstInput(team: TeamFolder, folder: AgentFolder): string {
  return `This is the whole spec. A read-only copy is at ${team.spec}.

<spec>
${readSpec(team)}
</spec>

Your folders:
- Work folder, only yours: ${folder.work}
- Shared attachments folder: ${team.attachments}

Your first task: turn the spec into the task list ${team.plan}. For each task, write the number of its spec item, its owner, its state, and the reading you chose where the spec is unclear. Then work through the list.
`;
}
