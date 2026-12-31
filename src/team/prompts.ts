import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { PlacedPost } from "../board/board.ts";
import { describePost, maskHumanHeader } from "../delivery/format.ts";
import type { Repository } from "../hub/repository.ts";
import { type AgentFolder, readSpec, type TeamFolder } from "./folder.ts";
import { LEAD } from "./lead.ts";
import { describeSoul } from "./soul.ts";

const PROMPTS = new URL("../../prompts/", import.meta.url);
const SOUL_TEMPLATES = fileURLToPath(new URL("souls", PROMPTS));

export const readPrompt = (name: string): string =>
  readFileSync(new URL(`${name}.md`, PROMPTS), "utf8").trim();

function describeRepository({ baseBranch, teamBranch }: Repository): string {
  return readPrompt("repository-rules")
    .replaceAll("{{base-branch}}", () => baseBranch)
    .replaceAll("{{team-branch}}", () => teamBranch);
}

export function createSystemPrompt(
  name: string,
  soul: string,
  repository: Repository | null,
): string {
  const rules = [
    readPrompt("common-rules"),
    ...(repository === null ? [] : [describeRepository(repository)]),
    ...(name === LEAD
      ? [readPrompt("lead-rules").replaceAll("{{soul-templates}}", () => SOUL_TEMPLATES)]
      : []),
  ];
  return `${[...rules, "# Your soul", soul].join("\n\n")}\n`;
}

function describeFolders(team: TeamFolder, folder: AgentFolder): string {
  return `Your folders:
- Work folder, only yours: ${folder.work}
- Shared attachments folder: ${team.attachments}`;
}

export function createLeadInput(team: TeamFolder, folder: AgentFolder): string {
  return `This is the whole spec. A read-only copy is at ${team.spec}.

<spec>
${readSpec(team)}
</spec>

${describeFolders(team, folder)}

Your first task: turn the spec into the plan ${team.plan}, in the form that your rules give. Then decide which agents the plan needs, if any, and spawn them. Then work through the list with them.
`;
}

export interface TeamMember {
  name: string;
  soulFirstLine: string;
}

export function createCatchUp(
  team: TeamFolder,
  folder: AgentFolder,
  peers: TeamMember[],
  posts: PlacedPost[],
): string {
  const roster = peers.map(
    ({ name, soulFirstLine }) => `- ${name}: ${maskHumanHeader(describeSoul(soulFirstLine))}`,
  );
  const recent = posts.map(({ post, room }) => describePost(post, room));
  return `You have just joined the team. Your job is in your soul, in your system prompt.

- Spec, a read-only copy: ${team.spec}
- Plan, which lead keeps: ${team.plan}

${describeFolders(team, folder)}

The other agents in the team:
${roster.join("\n")}

${recent.length === 0 ? "There are no posts in your rooms yet." : `The last posts in your rooms, oldest first:\n\n${recent.join("\n\n")}`}

Your first task comes as a DM from lead. Do not start on anything before it arrives.
`;
}
