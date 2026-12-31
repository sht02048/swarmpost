import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { createAgentMcpConfig } from "../sandbox/mcp-config.ts";
import { createAgentSettings } from "../sandbox/settings.ts";
import { secretsDirectory } from "./config.ts";
import type { AgentFolder, TeamFolder } from "./folder.ts";
import { LEAD } from "./lead.ts";
import { createSystemPrompt } from "./prompts.ts";

export interface AgentFiles {
  name: string;
  soul: string;
  boardUrl: string;
  boardToken: string;
  allowedDomains: string[];
}

export async function writeAgentFiles(
  team: TeamFolder,
  folder: AgentFolder,
  { name, soul, boardUrl, boardToken, allowedDomains }: AgentFiles,
): Promise<void> {
  for (const directory of [folder.work, folder.temporary, dirname(folder.settings)]) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
  }
  const settings = createAgentSettings(
    {
      teamRoot: team.root,
      writableDirectories: [folder.work, folder.temporary, team.attachments],
      writableFiles: name === LEAD ? [team.plan] : [],
      privateDirectories: [team.state, team.logs, secretsDirectory()],
    },
    allowedDomains,
  );
  const mcpConfig = createAgentMcpConfig(boardUrl, boardToken);
  await writeFile(folder.settings, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  await writeFile(folder.mcpConfig, JSON.stringify(mcpConfig), { mode: 0o600 });
  await writeFile(folder.systemPrompt, createSystemPrompt(name, soul), { mode: 0o600 });
}
