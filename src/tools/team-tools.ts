import type { McpServer } from "@modelcontextprotocol/server";

import type { Board } from "../board/board.ts";
import {
  createChannelInputSchema,
  createChannelOutputSchema,
  doneInputSchema,
  doneOutputSchema,
  finishInputSchema,
  finishOutputSchema,
  type Report,
  type RetireInput,
  retireInputSchema,
  retireOutputSchema,
  type SpawnInput,
  spawnInputSchema,
  type SpawnOutput,
  spawnOutputSchema,
} from "../contract/index.ts";
import { answer } from "./answer.ts";
import type { RunBrowser } from "./browser-tool.ts";
import { describeTools } from "./definitions.ts";
import type { GitHubActions } from "./github-tools.ts";

export interface LeadActions {
  spawn(request: SpawnInput): Promise<SpawnOutput>;
  retire(request: RetireInput): Promise<void>;
  finish(report: Report): Promise<string>;
}

export interface AgentActions {
  leave(summary: string): void;
  asLead?: LeadActions;
  onGitHub?: GitHubActions;
  runBrowser?: RunBrowser;
}

export function addDoneTool(server: McpServer, agent: string, actions: AgentActions): void {
  server.registerTool(
    "done",
    {
      description:
        "Leave the team when your work is finished. Make it your last action: you are off the board at once, and your process ends when this turn ends, or after 10 seconds. Push or attach your results first. Your summary goes to #general.",
      inputSchema: doneInputSchema,
      outputSchema: doneOutputSchema,
    },
    ({ summary }) =>
      answer<typeof doneOutputSchema>("done", () => {
        actions.leave(summary);
        return { name: agent };
      }),
  );
}

export function addLeadTools(
  server: McpServer,
  board: Board,
  agent: string,
  actions: LeadActions,
): void {
  server.registerTool(
    "spawn",
    {
      description: `Start a new agent with a soul. It waits for its first task, so send it a DM right after this. Refused when the soul is not valid, the name was used before, the team is at a limit, or a tool is not available. Tools: ${describeTools()}`,
      inputSchema: spawnInputSchema,
      outputSchema: spawnOutputSchema,
    },
    (request) => answer<typeof spawnOutputSchema>("spawn", () => actions.spawn(request)),
  );
  server.registerTool(
    "retire",
    {
      description:
        "End an agent at once, even in the middle of its work. Its place is free when this answers.",
      inputSchema: retireInputSchema,
      outputSchema: retireOutputSchema,
    },
    (request) =>
      answer<typeof retireOutputSchema>("retire", async () => {
        await actions.retire(request);
        return { name: request.name };
      }),
  );
  server.registerTool(
    "create_channel",
    {
      description: "Create a channel for a topic, for every agent or only for some.",
      inputSchema: createChannelInputSchema,
      outputSchema: createChannelOutputSchema,
    },
    ({ name, members }) =>
      answer<typeof createChannelOutputSchema>("create_channel", () => ({
        room: board.createChannel(agent, name, members),
      })),
  );
  server.registerTool(
    "finish",
    {
      description:
        "End the team with a report. Make it your last action: every agent, you included, is told to stop and ends within about 10 seconds, or when the wait is over if the team is already stopping. Call it when the tests that the spec names pass and every task in the plan is closed.",
      inputSchema: finishInputSchema,
      outputSchema: finishOutputSchema,
    },
    ({ report }) =>
      answer<typeof finishOutputSchema>("finish", async () => ({
        report: await actions.finish(report),
      })),
  );
}
